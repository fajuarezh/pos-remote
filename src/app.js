import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import syncRouter from './routes/sync.js';
import biRouter from './routes/bi.js';
import devicesRouter from './routes/devices.js';

const app = express();

const isTest = process.env.NODE_ENV === 'test';

app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(helmet());
app.use(cors());
app.use(express.json({ limit: '10mb' }));

const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 1000,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => isTest,
});
app.use(globalLimiter);

const linkLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { ok: false, error: 'Demasiadas solicitudes de vinculacion. Intente nuevamente en 15 minutos' },
  skip: () => isTest,
});
app.use('/api/v1/devices/link', linkLimiter);
app.use('/api/v1/stores/devices/link', linkLimiter);

app.get('/health', (req, res) => res.json({ ok: true, timestamp: new Date().toISOString() }));
app.get('/api/v1/health', (req, res) => res.json({ ok: true, timestamp: new Date().toISOString() }));

app.use('/api/v1/sync', syncRouter);
app.use('/api/v1/bi', biRouter);
app.use('/api/v1/devices', devicesRouter);
app.use('/api/v1/stores', devicesRouter);

app.use((req, res) => res.status(404).json({ ok: false, error: 'Ruta no encontrada' }));

app.use((err, req, res, _next) => {
  const status = err.status || 500;
  console.error(JSON.stringify({
    timestamp: new Date().toISOString(),
    method: req.method,
    path: req.path,
    status,
    error: err.message
  }));
  res.status(status).json({ ok: false, error: err.message || 'Error interno del servidor remoto' });
});

export default app;
