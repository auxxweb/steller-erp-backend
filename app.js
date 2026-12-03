import express from 'express';
import compression from 'compression';
import helmet from 'helmet';
import morgan from 'morgan';
import cors from 'cors';
import env from './config/env.js';
import corsOptions from './config/cors.js';
import apiRoutes from './routes/index.js';
import notFound from './middleware/notFound.js';
import errorHandler from './middleware/errorHandler.js';

const app = express();

// Behind a reverse proxy / load balancer set TRUST_PROXY (e.g. 1) so req.ip is the
// real client address (used by auth rate limiting). Off by default to prevent spoofing.
if (env.trustProxy !== undefined) {
  app.set('trust proxy', env.trustProxy);
}

// Security & logging
app.use(helmet());
app.use(compression({ threshold: 1024 }));
app.use(morgan(env.nodeEnv === 'production' ? 'combined' : 'dev'));
app.use(cors(corsOptions));

// Body parsing
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
// Express 5 leaves req.body undefined when no body parser matched; validators expect an object.
app.use((req, _res, next) => {
  if (req.body === undefined) req.body = {};
  next();
});

// API routes
app.use('/api/v1', apiRoutes);

// Health at root for load balancers
app.get('/health', (_req, res) => {
  res.status(200).json({ status: 'ok', service: 'stellar-erp-api' });
});

app.use(notFound);
app.use(errorHandler);

export default app;
