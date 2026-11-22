import pg from 'pg';

const isLambda = Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.LAMBDA_TASK_ROOT);

let poolInstance = null;

export function getPool() {
  if (!poolInstance) {
    if (!process.env.DATABASE_URL) {
      throw new Error('Falta DATABASE_URL en las variables de entorno');
    }
    poolInstance = new pg.Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.DATABASE_SSL === 'off' ? false : { rejectUnauthorized: false },
      max: Number(process.env.PG_MAX_POOL ?? (isLambda ? 2 : 5)),
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 5000,
    });
  }
  return poolInstance;
}

const pool = {
  query: (...args) => getPool().query(...args),
  connect: (...args) => getPool().connect(...args),
  on: (...args) => getPool().on(...args),
  end: (...args) => (poolInstance ? poolInstance.end(...args) : Promise.resolve()),
};

export default pool;
