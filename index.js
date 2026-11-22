import app from './src/app.js';
import { handler } from './src/lambda.js';

const endpoint = process.env.AWS_LAMBDA_HTTP_ENDPOINT;

if (endpoint) {
  let host = '0.0.0.0';
  let port = 8080;

  if (endpoint.includes(':')) {
    const parts = endpoint.split(':');
    port = parseInt(parts[parts.length - 1], 10);
    host = parts.slice(0, -1).join(':') || '0.0.0.0';
  } else if (!isNaN(Number(endpoint))) {
    port = parseInt(endpoint, 10);
  }

  app.listen(port, host, () => {
    console.log(`[Web Function] Servidor escuchando en http://${host}:${port}`);
  });
}

export { handler };
export default app;
