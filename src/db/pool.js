import pg from 'pg';

if (!process.env.DATABASE_URL) throw new Error('Falta DATABASE_URL en el archivo .env');

const isLambda = Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.LAMBDA_TASK_ROOT);

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  // Supabase exige SSL. En desarrollo no validamos la cadena de certificados;
  // en producción conviene descargar el certificado CA desde el panel de Supabase
  // (configuración de la base de datos, sección SSL) y validarlo.
  // Para pruebas contra un Postgres local sin SSL, usa DATABASE_SSL=off en el .env.
  ssl: process.env.DATABASE_SSL === 'off' ? false : { rejectUnauthorized: false },
  max: Number(process.env.PG_MAX_POOL ?? (isLambda ? 2 : 5)),
  idleTimeoutMillis: 10000,
  connectionTimeoutMillis: 5000,
});

export default pool;
