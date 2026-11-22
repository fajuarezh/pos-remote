-- Esquemas analíticos. No los agregues a "Exposed schemas" de la Data API de Supabase.
CREATE SCHEMA IF NOT EXISTS etl;
CREATE SCHEMA IF NOT EXISTS staging;
CREATE SCHEMA IF NOT EXISTS dwh;
CREATE SCHEMA IF NOT EXISTS mart;

-- Costos: dato que solo existe en la nube (lo registrará el dueño en línea)
CREATE TABLE cloud_product_costs (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id       UUID NOT NULL,
  product_id     UUID NOT NULL,
  cost_cents     INTEGER NOT NULL CHECK (cost_cents >= 0),
  effective_from TIMESTAMPTZ NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_cost_effective UNIQUE (store_id, product_id, effective_from),
  FOREIGN KEY (store_id, product_id) REFERENCES cloud_products (store_id, id) ON DELETE CASCADE
);
ALTER TABLE cloud_product_costs ENABLE ROW LEVEL SECURITY;

-- ===== Control del ETL =====
CREATE TABLE etl.state (
  pipeline    TEXT PRIMARY KEY,
  cursor_time TIMESTAMPTZ NOT NULL DEFAULT '1970-01-01T00:00:00Z',
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE etl.run_log (
  id             BIGSERIAL PRIMARY KEY,
  started_at     TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  finished_at    TIMESTAMPTZ,
  status         TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'ok', 'error')),
  headers_loaded INTEGER,
  lines_loaded   INTEGER,
  prices_loaded  INTEGER,
  error          TEXT
);

-- ===== STAGING (temporal, sin registro de transacciones: más rápido) =====
CREATE UNLOGGED TABLE staging.sale_headers (
  store_id          UUID NOT NULL,
  sale_id           UUID NOT NULL,
  device_id         UUID NOT NULL,
  sale_date         DATE NOT NULL,
  sold_at           TIMESTAMPTZ NOT NULL,
  sold_hour         SMALLINT NOT NULL,
  payment_method    VARCHAR(20) NOT NULL,
  status            VARCHAR(20) NOT NULL,
  total_cents       INTEGER NOT NULL,
  amount_paid_cents INTEGER NOT NULL,
  change_cents      INTEGER NOT NULL,
  voided_at         TIMESTAMPTZ,
  void_reason       TEXT,
  PRIMARY KEY (store_id, sale_id)
);

CREATE UNLOGGED TABLE staging.sale_lines (
  store_id         UUID NOT NULL,
  sale_id          UUID NOT NULL,
  line_no          INTEGER NOT NULL,
  product_id       UUID NOT NULL,
  product_name     VARCHAR(200) NOT NULL,
  category_key     TEXT NOT NULL,
  category_label   TEXT NOT NULL,
  quantity         NUMERIC(10, 3) NOT NULL,
  unit_price_cents INTEGER NOT NULL,
  subtotal_cents   INTEGER NOT NULL,
  PRIMARY KEY (store_id, sale_id, line_no)
);

CREATE UNLOGGED TABLE staging.products (
  store_id         UUID NOT NULL,
  product_id       UUID NOT NULL,
  barcode          VARCHAR(50),
  name             VARCHAR(200) NOT NULL,
  category_key     TEXT NOT NULL,
  category_label   TEXT NOT NULL,
  unit_price_cents INTEGER NOT NULL,
  is_active        BOOLEAN NOT NULL,
  updated_at       TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (store_id, product_id)
);

-- ===== DWH: dimensiones =====
CREATE TABLE dwh.dim_store (
  store_id UUID PRIMARY KEY,
  code     VARCHAR(50)  NOT NULL,
  name     VARCHAR(150) NOT NULL,
  status   VARCHAR(20)  NOT NULL
);

CREATE TABLE dwh.dim_category (
  category_id  SERIAL PRIMARY KEY,
  category_key TEXT NOT NULL UNIQUE,      -- nombre normalizado (minúsculas, sin tildes)
  display_name TEXT NOT NULL
);

CREATE TABLE dwh.dim_product (
  store_id          UUID NOT NULL,
  product_id        UUID NOT NULL,
  barcode           VARCHAR(50),
  name              VARCHAR(200) NOT NULL,
  category_id       INTEGER NOT NULL REFERENCES dwh.dim_category (category_id),
  unit_price_cents  INTEGER NOT NULL,
  is_active         BOOLEAN NOT NULL,
  source_updated_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (store_id, product_id)
);

CREATE TABLE dwh.dim_date (
  date_key   DATE PRIMARY KEY,
  year       SMALLINT NOT NULL,
  month      SMALLINT NOT NULL,
  day        SMALLINT NOT NULL,
  iso_dow    SMALLINT NOT NULL,           -- 1 = lunes ... 7 = domingo
  is_weekend BOOLEAN  NOT NULL
);

-- ===== DWH: hechos =====
CREATE TABLE dwh.fact_sale (
  store_id          UUID NOT NULL REFERENCES dwh.dim_store (store_id),
  sale_id           UUID NOT NULL,
  device_id         UUID NOT NULL,
  sale_date         DATE NOT NULL REFERENCES dwh.dim_date (date_key),
  sold_at           TIMESTAMPTZ NOT NULL,
  sold_hour         SMALLINT NOT NULL,
  payment_method    VARCHAR(20) NOT NULL,
  status            VARCHAR(20) NOT NULL,
  total_cents       INTEGER NOT NULL,
  amount_paid_cents INTEGER NOT NULL,
  change_cents      INTEGER NOT NULL,
  voided_at         TIMESTAMPTZ,
  void_reason       TEXT,
  loaded_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (store_id, sale_id)
);

CREATE TABLE dwh.fact_sale_line (
  store_id         UUID NOT NULL,
  sale_id          UUID NOT NULL,
  line_no          INTEGER NOT NULL,
  product_id       UUID NOT NULL,          -- tal como llegó; el alias se resuelve en la vista
  product_name     VARCHAR(200) NOT NULL,  -- nombre al momento de la venta
  category_id      INTEGER NOT NULL REFERENCES dwh.dim_category (category_id),
  quantity         NUMERIC(10, 3) NOT NULL,
  unit_price_cents INTEGER NOT NULL,
  subtotal_cents   INTEGER NOT NULL,
  PRIMARY KEY (store_id, sale_id, line_no),
  FOREIGN KEY (store_id, sale_id) REFERENCES dwh.fact_sale (store_id, sale_id) ON DELETE CASCADE
);

CREATE TABLE dwh.fact_price_history (
  store_id         UUID NOT NULL,
  device_id        UUID NOT NULL,
  local_id         INTEGER NOT NULL,
  product_id       UUID NOT NULL,
  effective_from   TIMESTAMPTZ NOT NULL,
  unit_price_cents INTEGER NOT NULL,
  PRIMARY KEY (store_id, device_id, local_id)
);
CREATE INDEX idx_fact_price_product ON dwh.fact_price_history (store_id, product_id, effective_from);

-- ===== Vistas que resuelven alias y costos =====
CREATE VIEW dwh.v_sale_line AS
SELECT l.store_id, l.sale_id, l.line_no,
       s.sale_date, s.sold_at, s.sold_hour, s.payment_method, s.status,
       COALESCE(a.canonical_product_id, l.product_id) AS product_id,
       l.product_name, l.category_id,
       l.quantity, l.unit_price_cents, l.subtotal_cents,
       c.cost_cents AS unit_cost_cents,
       CASE WHEN c.cost_cents IS NULL THEN NULL
            ELSE ROUND(l.quantity * c.cost_cents)::INTEGER END AS cost_cents
  FROM dwh.fact_sale_line l
  JOIN dwh.fact_sale s ON s.store_id = l.store_id AND s.sale_id = l.sale_id
  LEFT JOIN public.cloud_product_aliases a
         ON a.store_id = l.store_id AND a.alias_product_id = l.product_id
  LEFT JOIN LATERAL (
        SELECT pc.cost_cents
          FROM public.cloud_product_costs pc
         WHERE pc.store_id = l.store_id
           AND pc.product_id = COALESCE(a.canonical_product_id, l.product_id)
           AND pc.effective_from <= s.sold_at
         ORDER BY pc.effective_from DESC
         LIMIT 1
  ) c ON TRUE;

CREATE VIEW dwh.v_price_change AS
SELECT store_id, product_id, effective_from, unit_price_cents,
       LAG(unit_price_cents) OVER w                      AS previous_price_cents,
       unit_price_cents - LAG(unit_price_cents) OVER w   AS delta_cents
  FROM dwh.fact_price_history
WINDOW w AS (PARTITION BY store_id, product_id ORDER BY effective_from);

-- ===== MARTS (lo que consumirá la app) =====
CREATE MATERIALIZED VIEW mart.daily_sales AS
SELECT t.*, t.cash_sales_cents - t.change_on_digital_cents AS expected_cash_cents
  FROM (
    SELECT store_id, sale_date,
           COUNT(*) FILTER (WHERE status = 'completed') AS tickets,
           COALESCE(SUM(total_cents) FILTER (WHERE status = 'completed'), 0) AS revenue_cents,
           COALESCE(SUM(total_cents) FILTER (WHERE status = 'completed' AND payment_method = 'cash'), 0) AS cash_sales_cents,
           COALESCE(SUM(total_cents) FILTER (WHERE status = 'completed' AND payment_method = 'yape'), 0) AS yape_sales_cents,
           COALESCE(SUM(total_cents) FILTER (WHERE status = 'completed' AND payment_method = 'plin'), 0) AS plin_sales_cents,
           COALESCE(SUM(total_cents) FILTER (WHERE status = 'completed' AND payment_method = 'credit'), 0) AS credit_sales_cents,
           COALESCE(SUM(change_cents) FILTER (WHERE status = 'completed' AND payment_method IN ('yape', 'plin')), 0) AS change_on_digital_cents,
           COUNT(*) FILTER (WHERE status = 'voided') AS voided_tickets,
           COALESCE(SUM(total_cents) FILTER (WHERE status = 'voided'), 0) AS voided_cents
      FROM dwh.fact_sale
     GROUP BY store_id, sale_date
  ) t;
CREATE UNIQUE INDEX uq_mart_daily_sales ON mart.daily_sales (store_id, sale_date);

CREATE MATERIALIZED VIEW mart.product_daily AS
SELECT g.store_id, g.sale_date, g.product_id,
       COALESCE(dp.name, g.snapshot_name) AS product_name,
       g.units, g.revenue_cents, g.cost_cents, g.profit_cents, g.lines_without_cost
  FROM (
    SELECT store_id, sale_date, product_id,
           MAX(product_name)                          AS snapshot_name,
           SUM(quantity)                              AS units,
           SUM(subtotal_cents)                        AS revenue_cents,
           SUM(cost_cents)                            AS cost_cents,
           SUM(subtotal_cents - cost_cents)           AS profit_cents,   -- solo líneas con costo conocido
           COUNT(*) FILTER (WHERE cost_cents IS NULL) AS lines_without_cost
      FROM dwh.v_sale_line
     WHERE status = 'completed'
     GROUP BY store_id, sale_date, product_id
  ) g
  LEFT JOIN dwh.dim_product dp ON dp.store_id = g.store_id AND dp.product_id = g.product_id;
CREATE UNIQUE INDEX uq_mart_product_daily ON mart.product_daily (store_id, sale_date, product_id);

CREATE MATERIALIZED VIEW mart.category_daily AS
SELECT g.store_id, g.sale_date, g.category_id, dc.display_name AS category,
       g.units, g.revenue_cents, g.cost_cents, g.profit_cents, g.lines_without_cost
  FROM (
    SELECT store_id, sale_date, category_id,
           SUM(quantity)                              AS units,
           SUM(subtotal_cents)                        AS revenue_cents,
           SUM(cost_cents)                            AS cost_cents,
           SUM(subtotal_cents - cost_cents)           AS profit_cents,
           COUNT(*) FILTER (WHERE cost_cents IS NULL) AS lines_without_cost
      FROM dwh.v_sale_line
     WHERE status = 'completed'
     GROUP BY store_id, sale_date, category_id
  ) g
  JOIN dwh.dim_category dc ON dc.category_id = g.category_id;
CREATE UNIQUE INDEX uq_mart_category_daily ON mart.category_daily (store_id, sale_date, category_id);
