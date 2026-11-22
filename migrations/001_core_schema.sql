-- 1. Bodegas
CREATE TABLE stores (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code            VARCHAR(50)  NOT NULL UNIQUE,
  name            VARCHAR(150) NOT NULL,
  owner_name      VARCHAR(150) NOT NULL,
  admin_pin_hash  TEXT NOT NULL,
  admin_pin_salt  TEXT NOT NULL,
  pin_version     INTEGER NOT NULL DEFAULT 1,
  status          VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Dispositivos vinculados a cada bodega
CREATE TABLE store_devices (
  store_id        UUID NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  id              UUID NOT NULL,                      -- device_id generado en el celular
  device_name     VARCHAR(100) NOT NULL,
  sync_token_hash TEXT NOT NULL,
  status          VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  last_synced_at  TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (store_id, id)
);
CREATE UNIQUE INDEX uq_store_devices_token ON store_devices (sync_token_hash);

-- 3. Catálogo de productos por bodega
CREATE TABLE cloud_products (
  store_id          UUID NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  id                UUID NOT NULL,                    -- UUID generado en el celular
  barcode           VARCHAR(50),
  name              VARCHAR(200) NOT NULL,
  category          VARCHAR(100) NOT NULL DEFAULT 'Otros',
  unit_price_cents  INTEGER NOT NULL CHECK (unit_price_cents >= 0),
  is_active         BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),   -- reloj del celular (regla LWW)
  server_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),   -- reloj del servidor (cursor de descarga)
  PRIMARY KEY (store_id, id),
  CONSTRAINT uq_store_barcode UNIQUE (store_id, barcode)
);
CREATE INDEX idx_cloud_products_pull ON cloud_products (store_id, server_updated_at, id);
CREATE INDEX idx_cloud_products_category ON cloud_products (store_id, category);

-- 4. Alias: productos duplicados por código de barras entre celulares
CREATE TABLE cloud_product_aliases (
  store_id             UUID NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  alias_product_id     UUID NOT NULL,
  canonical_product_id UUID NOT NULL,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (store_id, alias_product_id),
  FOREIGN KEY (store_id, canonical_product_id) REFERENCES cloud_products (store_id, id) ON DELETE CASCADE,
  CHECK (alias_product_id <> canonical_product_id)
);

-- 5. Histórico de precios (idempotente por celular + id local)
CREATE TABLE cloud_product_price_history (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id          UUID NOT NULL,
  device_id         UUID NOT NULL,
  local_id          INTEGER NOT NULL,
  product_id        UUID NOT NULL,
  unit_price_cents  INTEGER NOT NULL CHECK (unit_price_cents >= 0),
  effective_from    TIMESTAMPTZ NOT NULL,
  synced_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_price_device_local UNIQUE (store_id, device_id, local_id),
  FOREIGN KEY (store_id, product_id) REFERENCES cloud_products (store_id, id) ON DELETE CASCADE,
  -- Diferible: permite borrar una bodega completa (la comprobación se hace al final de la transacción),
  -- pero sigue impidiendo borrar un dispositivo que aún tenga registros.
  FOREIGN KEY (store_id, device_id)  REFERENCES store_devices (store_id, id) DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX idx_price_history_product ON cloud_product_price_history (store_id, product_id, effective_from);

-- 6. Cabeceras de venta
CREATE TABLE cloud_sale_headers (
  store_id          UUID NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  id                UUID NOT NULL,                    -- mismo UUID generado en el celular
  device_id         UUID NOT NULL,
  sale_date         DATE NOT NULL,
  sold_at           TIMESTAMPTZ NOT NULL,
  total_cents       INTEGER NOT NULL CHECK (total_cents >= 0),
  payment_method    VARCHAR(20) NOT NULL CHECK (payment_method IN ('cash', 'yape', 'plin', 'credit')),
  amount_paid_cents INTEGER NOT NULL CHECK (amount_paid_cents >= 0),
  change_cents      INTEGER NOT NULL DEFAULT 0 CHECK (change_cents >= 0),
  credit_balance_cents INTEGER NOT NULL DEFAULT 0 CHECK (credit_balance_cents >= 0),
  status            VARCHAR(20) NOT NULL DEFAULT 'completed' CHECK (status IN ('completed', 'voided')),
  voided_at         TIMESTAMPTZ,
  void_reason       TEXT,
  received_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),   -- primera vez que llegó a la nube
  server_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),   -- cada upsert (cursor del ETL)
  PRIMARY KEY (store_id, id),
  FOREIGN KEY (store_id, device_id) REFERENCES store_devices (store_id, id) DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT chk_paid_change CHECK (
    status = 'voided'
    OR (payment_method <> 'credit' AND amount_paid_cents >= total_cents AND change_cents = amount_paid_cents - total_cents AND credit_balance_cents = 0)
    OR (payment_method = 'credit' AND amount_paid_cents <= total_cents AND change_cents = 0 AND credit_balance_cents = total_cents - amount_paid_cents)
  ),
  CONSTRAINT chk_void   CHECK ((status = 'voided') = (voided_at IS NOT NULL))
);
CREATE INDEX idx_sales_store_date ON cloud_sale_headers (store_id, sale_date);
CREATE INDEX idx_sales_store_status ON cloud_sale_headers (store_id, status, sale_date);
CREATE INDEX idx_sales_etl ON cloud_sale_headers (server_updated_at);

-- 7. Detalle de venta (líneas inmutables)
CREATE TABLE cloud_sale_details (
  store_id          UUID NOT NULL,
  sale_id           UUID NOT NULL,
  line_no           INTEGER NOT NULL CHECK (line_no > 0),
  product_id        UUID NOT NULL,                    -- sin FK: el ETL resuelve alias con LEFT JOIN
  barcode           VARCHAR(50),
  product_name      VARCHAR(200) NOT NULL,
  category          VARCHAR(100) NOT NULL DEFAULT 'Otros',
  quantity          NUMERIC(10, 3) NOT NULL CHECK (quantity > 0),
  unit_price_cents  INTEGER NOT NULL CHECK (unit_price_cents >= 0),
  subtotal_cents    INTEGER NOT NULL CHECK (subtotal_cents >= 0),
  PRIMARY KEY (store_id, sale_id, line_no),
  FOREIGN KEY (store_id, sale_id) REFERENCES cloud_sale_headers (store_id, id) ON DELETE CASCADE
);

-- Seguridad: Supabase expone por defecto las tablas de "public" mediante su API REST automática.
-- Con RLS activado y sin políticas, esa vía queda bloqueada; tu backend entra por conexión
-- directa a Postgres y no se ve afectado.
ALTER TABLE stores                      ENABLE ROW LEVEL SECURITY;
ALTER TABLE store_devices               ENABLE ROW LEVEL SECURITY;
ALTER TABLE cloud_products              ENABLE ROW LEVEL SECURITY;
ALTER TABLE cloud_product_aliases       ENABLE ROW LEVEL SECURITY;
ALTER TABLE cloud_product_price_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE cloud_sale_headers          ENABLE ROW LEVEL SECURITY;
ALTER TABLE cloud_sale_details          ENABLE ROW LEVEL SECURITY;
