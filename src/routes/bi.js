import { Router } from 'express';
import pool from '../db/pool.js';
import { authenticateDevice } from '../middleware/auth.js';

const router = Router();
router.use(authenticateDevice);

function formatToDate(val, defaultVal) {
  if (!val) return defaultVal;
  const s = String(val).trim();
  if (/^\d{8}$/.test(s)) {
    return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  }
  return s;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

router.get('/summary', async (req, res, next) => {
  const { from, to } = req.query;

  const todayStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date());
  const fromDate = formatToDate(from, todayStr);
  const toDate = formatToDate(to, todayStr);

  if (!DATE_RE.test(fromDate) || !DATE_RE.test(toDate)) {
    return res.status(400).json({ ok: false, error: 'Formato de fecha invalido. Use YYYY-MM-DD o YYYYMMDD' });
  }

  const client = await pool.connect();
  try {
    const { rows: salesSummary } = await client.query(
      `SELECT
         COALESCE(SUM(revenue_cents), 0)::BIGINT AS total_revenue_cents,
         COALESCE(SUM(cash_sales_cents), 0)::BIGINT AS cash_cents,
         COALESCE(SUM(yape_sales_cents), 0)::BIGINT AS yape_cents,
         COALESCE(SUM(plin_sales_cents), 0)::BIGINT AS plin_cents,
         COALESCE(SUM(credit_sales_cents), 0)::BIGINT AS credit_cents,
         COALESCE(SUM(tickets), 0)::INTEGER AS valid_transactions,
         COALESCE(SUM(voided_tickets), 0)::INTEGER AS voided_transactions,
         COALESCE(SUM(voided_cents), 0)::BIGINT AS voided_cents
        FROM mart.daily_sales
       WHERE store_id = $1 AND sale_date >= $2 AND sale_date <= $3`,
      [req.store_id, fromDate, toDate]
    );

    const summary = salesSummary[0] || {};
    const totalRevenueCents = Number(summary.total_revenue_cents ?? 0);
    const validCount = Number(summary.valid_transactions ?? 0);
    const voidedCount = Number(summary.voided_transactions ?? 0);
    const totalTx = validCount + voidedCount;
    const cancellationRate = totalTx > 0 ? Number(((voidedCount / totalTx) * 100).toFixed(2)) : 0;

    const { rows: topProducts } = await client.query(
      `SELECT product_id, product_name,
              SUM(units) AS units_sold,
              SUM(revenue_cents) AS revenue_cents,
              SUM(profit_cents) AS profit_cents
         FROM mart.product_daily
        WHERE store_id = $1 AND sale_date >= $2 AND sale_date <= $3
        GROUP BY product_id, product_name
        ORDER BY revenue_cents DESC
        LIMIT 10`,
      [req.store_id, fromDate, toDate]
    );

    const { rows: peakHours } = await client.query(
      `SELECT sold_hour,
              COUNT(*)::INTEGER AS transactions,
              SUM(total_cents)::BIGINT AS revenue_cents
         FROM dwh.fact_sale
        WHERE store_id = $1 AND sale_date >= $2 AND sale_date <= $3 AND status = 'completed'
        GROUP BY sold_hour
        ORDER BY transactions DESC
        LIMIT 5`,
      [req.store_id, fromDate, toDate]
    );

    res.json({
      ok: true,
      data: {
        period: {
          from: fromDate,
          to: toDate
        },
        kpis: {
          net_revenue: (totalRevenueCents / 100).toFixed(2),
          net_revenue_cents: totalRevenueCents,
          valid_transactions: validCount,
          cancelled_transactions: voidedCount,
          cancellation_rate_pct: cancellationRate,
          payment_split: {
            cash_cents: Number(summary.cash_cents ?? 0),
            yape_cents: Number(summary.yape_cents ?? 0),
            plin_cents: Number(summary.plin_cents ?? 0),
            credit_cents: Number(summary.credit_cents ?? 0),
            cash_total: (Number(summary.cash_cents ?? 0) / 100).toFixed(2),
            digital_total: ((Number(summary.yape_cents ?? 0) + Number(summary.plin_cents ?? 0)) / 100).toFixed(2)
          }
        },
        top_products: topProducts.map((p) => ({
          product_id: p.product_id,
          name: p.product_name,
          units_sold: Number(p.units_sold),
          revenue: (Number(p.revenue_cents) / 100).toFixed(2),
          revenue_cents: Number(p.revenue_cents),
          profit_cents: p.profit_cents ? Number(p.profit_cents) : null
        })),
        peak_hours: peakHours.map((h) => ({
          hour_of_day: Number(h.sold_hour),
          transactions: Number(h.transactions),
          revenue: (Number(h.revenue_cents) / 100).toFixed(2),
          revenue_cents: Number(h.revenue_cents)
        }))
      }
    });
  } catch (err) {
    next(err);
  } finally {
    client.release();
  }
});

export default router;

