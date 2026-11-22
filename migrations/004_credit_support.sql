ALTER TABLE cloud_sale_headers
  ADD COLUMN IF NOT EXISTS credit_balance_cents INTEGER NOT NULL DEFAULT 0 CHECK (credit_balance_cents >= 0);

ALTER TABLE cloud_sale_headers
  DROP CONSTRAINT IF EXISTS cloud_sale_headers_payment_method_check,
  DROP CONSTRAINT IF EXISTS chk_paid,
  DROP CONSTRAINT IF EXISTS chk_change,
  DROP CONSTRAINT IF EXISTS chk_paid_change;

ALTER TABLE cloud_sale_headers
  ADD CONSTRAINT cloud_sale_headers_payment_method_check CHECK (payment_method IN ('cash', 'yape', 'plin', 'credit'));

ALTER TABLE cloud_sale_headers
  ADD CONSTRAINT chk_paid_change CHECK (
    status = 'voided'
    OR (payment_method <> 'credit' AND amount_paid_cents >= total_cents AND change_cents = amount_paid_cents - total_cents AND credit_balance_cents = 0)
    OR (payment_method = 'credit' AND amount_paid_cents <= total_cents AND change_cents = 0 AND credit_balance_cents = total_cents - amount_paid_cents)
  );

DROP MATERIALIZED VIEW IF EXISTS mart.daily_sales;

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

CREATE UNIQUE INDEX IF NOT EXISTS uq_mart_daily_sales ON mart.daily_sales (store_id, sale_date);

