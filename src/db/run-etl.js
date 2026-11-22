import pool from './pool.js';

const { rows } = await pool.query('SELECT etl.run() AS result');
console.log(rows[0].result);
await pool.end();
