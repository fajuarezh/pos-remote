ALTER TABLE etl.state ENABLE ROW LEVEL SECURITY;
ALTER TABLE etl.run_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.sale_headers ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.sale_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE dwh.dim_store ENABLE ROW LEVEL SECURITY;
ALTER TABLE dwh.dim_category ENABLE ROW LEVEL SECURITY;
ALTER TABLE dwh.dim_product ENABLE ROW LEVEL SECURITY;
ALTER TABLE dwh.dim_date ENABLE ROW LEVEL SECURITY;
ALTER TABLE dwh.fact_sale ENABLE ROW LEVEL SECURITY;
ALTER TABLE dwh.fact_sale_line ENABLE ROW LEVEL SECURITY;
ALTER TABLE dwh.fact_price_history ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.stores
  ADD COLUMN IF NOT EXISTS failed_pin_attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS pin_locked_until TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_dim_product_category ON dwh.dim_product (category_id);
CREATE INDEX IF NOT EXISTS idx_fact_sale_date ON dwh.fact_sale (sale_date);
CREATE INDEX IF NOT EXISTS idx_fact_sale_line_category ON dwh.fact_sale_line (category_id);
CREATE INDEX IF NOT EXISTS idx_aliases_canonical ON public.cloud_product_aliases (store_id, canonical_product_id);
CREATE INDEX IF NOT EXISTS idx_cloud_sales_device ON public.cloud_sale_headers (store_id, device_id);

ALTER VIEW dwh.v_sale_line SET (security_invoker = true);
ALTER VIEW dwh.v_price_change SET (security_invoker = true);

ALTER FUNCTION etl.norm_text(TEXT) SET search_path = pg_catalog, public;
ALTER FUNCTION etl.category_key(TEXT) SET search_path = pg_catalog, public, etl;

CREATE OR REPLACE FUNCTION etl.run() RETURNS TEXT
LANGUAGE plpgsql
SET search_path = pg_catalog, public, etl, staging, dwh, mart
AS $$
DECLARE
  v_log_id    BIGINT;
  v_run_start TIMESTAMPTZ := clock_timestamp();
  v_cursor    TIMESTAMPTZ;
  v_since     TIMESTAMPTZ;
  v_headers   INTEGER := 0;
  v_lines     INTEGER := 0;
  v_prices    INTEGER := 0;
BEGIN
  IF NOT pg_try_advisory_xact_lock(727001) THEN
    RETURN 'omitido: ya hay una ejecución en curso';
  END IF;

  INSERT INTO etl.state (pipeline) VALUES ('main') ON CONFLICT DO NOTHING;
  SELECT cursor_time INTO v_cursor FROM etl.state WHERE pipeline = 'main';
  v_since := v_cursor - INTERVAL '2 minutes';

  INSERT INTO etl.run_log (started_at) VALUES (v_run_start) RETURNING id INTO v_log_id;

  BEGIN
    TRUNCATE staging.sale_headers, staging.sale_lines, staging.products;

    INSERT INTO staging.sale_headers
    SELECT h.store_id, h.id, h.device_id, h.sale_date, h.sold_at,
           EXTRACT(HOUR FROM h.sold_at AT TIME ZONE 'America/Lima')::SMALLINT,
           h.payment_method, h.status, h.total_cents, h.amount_paid_cents, h.change_cents,
           h.voided_at, h.void_reason
      FROM public.cloud_sale_headers h
     WHERE h.server_updated_at >= v_since AND h.server_updated_at <= v_run_start;
    GET DIAGNOSTICS v_headers = ROW_COUNT;

    INSERT INTO staging.sale_lines
    SELECT d.store_id, d.sale_id, d.line_no, d.product_id, d.product_name,
           etl.category_key(d.category),
           COALESCE(NULLIF(btrim(d.category), ''), 'Otros'),
           d.quantity, d.unit_price_cents, d.subtotal_cents
      FROM public.cloud_sale_details d
      JOIN staging.sale_headers sh ON sh.store_id = d.store_id AND sh.sale_id = d.sale_id;
    GET DIAGNOSTICS v_lines = ROW_COUNT;

    INSERT INTO staging.products
    SELECT p.store_id, p.id, p.barcode, p.name,
           etl.category_key(p.category),
           COALESCE(NULLIF(btrim(p.category), ''), 'Otros'),
           p.unit_price_cents, p.is_active, p.updated_at
      FROM public.cloud_products p
     WHERE p.server_updated_at >= v_since AND p.server_updated_at <= v_run_start;

    INSERT INTO dwh.dim_store (store_id, code, name, status)
    SELECT id, code, name, status FROM public.stores
    ON CONFLICT (store_id) DO UPDATE
      SET code = EXCLUDED.code, name = EXCLUDED.name, status = EXCLUDED.status;

    INSERT INTO dwh.dim_category (category_key, display_name)
    SELECT DISTINCT ON (category_key) category_key, category_label
      FROM (
        SELECT category_key, category_label FROM staging.products
        UNION ALL
        SELECT category_key, category_label FROM staging.sale_lines
      ) s
     ORDER BY category_key, category_label
    ON CONFLICT (category_key) DO NOTHING;

    INSERT INTO dwh.dim_product
      (store_id, product_id, barcode, name, category_id, unit_price_cents, is_active, source_updated_at)
    SELECT sp.store_id, sp.product_id, sp.barcode, sp.name, c.category_id,
           sp.unit_price_cents, sp.is_active, sp.updated_at
      FROM staging.products sp
      JOIN dwh.dim_category c ON c.category_key = sp.category_key
    ON CONFLICT (store_id, product_id) DO UPDATE
      SET barcode = EXCLUDED.barcode, name = EXCLUDED.name, category_id = EXCLUDED.category_id,
          unit_price_cents = EXCLUDED.unit_price_cents, is_active = EXCLUDED.is_active,
          source_updated_at = EXCLUDED.source_updated_at;

    INSERT INTO dwh.dim_date (date_key, year, month, day, iso_dow, is_weekend)
    SELECT d::DATE, EXTRACT(YEAR FROM d), EXTRACT(MONTH FROM d), EXTRACT(DAY FROM d),
           EXTRACT(ISODOW FROM d), EXTRACT(ISODOW FROM d) IN (6, 7)
      FROM generate_series(
             (SELECT MIN(sale_date) FROM staging.sale_headers),
             (SELECT MAX(sale_date) FROM staging.sale_headers),
             INTERVAL '1 day') AS d
    ON CONFLICT (date_key) DO NOTHING;

    INSERT INTO dwh.fact_sale
      (store_id, sale_id, device_id, sale_date, sold_at, sold_hour, payment_method, status,
       total_cents, amount_paid_cents, change_cents, voided_at, void_reason)
    SELECT store_id, sale_id, device_id, sale_date, sold_at, sold_hour, payment_method, status,
           total_cents, amount_paid_cents, change_cents, voided_at, void_reason
      FROM staging.sale_headers
    ON CONFLICT (store_id, sale_id) DO UPDATE
      SET amount_paid_cents = EXCLUDED.amount_paid_cents,
          change_cents = EXCLUDED.change_cents,
          status = EXCLUDED.status,
          voided_at = EXCLUDED.voided_at,
          void_reason = EXCLUDED.void_reason,
          loaded_at = NOW();

    INSERT INTO dwh.fact_sale_line
      (store_id, sale_id, line_no, product_id, product_name, category_id,
       quantity, unit_price_cents, subtotal_cents)
    SELECT l.store_id, l.sale_id, l.line_no, l.product_id, l.product_name, c.category_id,
           l.quantity, l.unit_price_cents, l.subtotal_cents
      FROM staging.sale_lines l
      JOIN dwh.dim_category c ON c.category_key = l.category_key
    ON CONFLICT (store_id, sale_id, line_no) DO NOTHING;

    INSERT INTO dwh.fact_price_history
      (store_id, device_id, local_id, product_id, effective_from, unit_price_cents)
    SELECT store_id, device_id, local_id, product_id, effective_from, unit_price_cents
      FROM public.cloud_product_price_history
     WHERE synced_at >= v_since AND synced_at <= v_run_start
    ON CONFLICT (store_id, device_id, local_id) DO NOTHING;
    GET DIAGNOSTICS v_prices = ROW_COUNT;

    REFRESH MATERIALIZED VIEW CONCURRENTLY mart.daily_sales;
    REFRESH MATERIALIZED VIEW CONCURRENTLY mart.product_daily;
    REFRESH MATERIALIZED VIEW CONCURRENTLY mart.category_daily;

    UPDATE etl.state SET cursor_time = v_run_start, updated_at = NOW() WHERE pipeline = 'main';
    UPDATE etl.run_log
       SET status = 'ok', finished_at = clock_timestamp(),
           headers_loaded = v_headers, lines_loaded = v_lines, prices_loaded = v_prices
     WHERE id = v_log_id;

    RETURN format('ok: %s ventas, %s líneas, %s precios', v_headers, v_lines, v_prices);

  EXCEPTION WHEN OTHERS THEN
    UPDATE etl.run_log
       SET status = 'error', finished_at = clock_timestamp(), error = SQLERRM
     WHERE id = v_log_id;
    RETURN 'error: ' || SQLERRM;
  END;
END;
$$;

