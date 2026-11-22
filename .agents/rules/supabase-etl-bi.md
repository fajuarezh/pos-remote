---
trigger: always_on
description: "Reglas de ETL, Staging e Idempotencia en Supabase (PostgreSQL)."
---
- **Idempotencia:** Todo lote recibido en `/api/v1/sync/batch` debe insertarse usando `ON CONFLICT (sale_id) DO UPDATE` para tolerar reintentos de red del dispositivo móvil.
- **Separación Staging vs Datamart:** Primero guarda el payload crudo en `staging_sync_batches`, luego ejecuta la transformación hacia las tablas `fact_sales` y `dim_*` dentro de una transacción o RPC de Supabase.