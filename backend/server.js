const express = require('express');
const fs = require('fs');
const mongoose = require('mongoose');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const cookieParser = require('cookie-parser');
const morgan = require('morgan');
const { createServer } = require('http');
const { Server } = require('socket.io');
const client = require('prom-client'); // ✅ ADDED
require('dotenv').config();

const authRoutes = require('./routes/auth');
const userRoutes = require('./routes/user');
const walletRoutes = require('./routes/wallet');
const transactionRoutes = require('./routes/transaction');
const paymentRoutes = require('./routes/payment');
const adminRoutes = require('./routes/admin');
const logger = require('./utils/logger');
const { notFound, errorHandler } = require('./middleware/errorHandler');

const app = express();
app.set('trust proxy', 1);
const server = createServer(app);

// ================= PROMETHEUS SETUP =================

// Create registry
const register = new client.Registry();

// Default system metrics (CPU, memory, etc.)
client.collectDefaultMetrics({ register });

// Custom metric: HTTP request counter
const httpRequestsTotal = new client.Counter({
  name: 'http_requests_total',
  help: 'Total number of HTTP requests',
  labelNames: ['method', 'route', 'status']
});

register.registerMetric(httpRequestsTotal);

// Middleware to count requests
app.use((req, res, next) => {
  res.on('finish', () => {
    httpRequestsTotal.inc({
      method: req.method,
      route: req.originalUrl,
      status: res.statusCode
    });
  });
  next();
});

// Metrics endpoint
app.get('/metrics', async (req, res) => {
  res.set('Content-Type', register.contentType);
  res.end(await register.metrics());
});

// ===================================================

const FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:3000';

const io = new Server(server, {
  cors: {
    origin: true,
    methods: ['GET', 'POST'],
    credentials: true
  }
});
global.io = io;

app.use(helmet());
app.use(cors({ origin: true, credentials: true }));
app.use(cookieParser());

app.use(
  express.json({
    limit: '10mb',
    verify: (req, res, buf) => {
      if (req.originalUrl === '/api/payment/webhook') {
        req.rawBody = buf.toString('utf8');
      }
    }
  })
);

app.use(express.urlencoded({ extended: true }));

app.use(
  morgan('combined', {
    stream: {
      write: (message) => logger.info(message.trim())
    }
  })
);

app.use(
  rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 200,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, message: 'Too many requests. Try again later.' }
  })
);

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many authentication attempts. Try later.' }
});

const DEFAULT_MONGODB_URIS = {
  development: 'mongodb://localhost:27017/digital-wallet',
  production: 'mongodb://mongo:27017/digital-wallet'
};

const isRunningInDocker = () =>
  process.env.RUNNING_IN_DOCKER === 'true' || fs.existsSync('/.dockerenv');

const resolveMongoUri = () => {
  const configuredUri =
    process.env.MONGODB_URI ||
    (process.env.NODE_ENV === 'production'
      ? DEFAULT_MONGODB_URIS.production
      : DEFAULT_MONGODB_URIS.development);

  if (!isRunningInDocker() && configuredUri.includes('mongo:27017')) {
    return configuredUri.replace('mongo:27017', 'localhost:27017');
  }

  return configuredUri;
};

const connectMongoDB = async () => {
  const configuredUri = resolveMongoUri();

  try {
    await mongoose.connect(configuredUri);
    logger.info('MongoDB connected successfully: %s', configuredUri);
  } catch (error) {
    logger.error('MongoDB connection error: %s', error.message);
    throw error;
  }
};

connectMongoDB().catch((error) => {
  logger.error('Failed to connect MongoDB: %s', error.message);
  process.exit(1);
});

io.on('connection', (socket) => {
  logger.info('Socket connected: %s', socket.id);

  socket.on('join-user-room', (userId) => {
    socket.join(`user-${userId}`);
  });

  socket.on('disconnect', () => {
    logger.info('Socket disconnected: %s', socket.id);
  });
});

// ================= ROUTES =================
app.use('/api/auth', authLimiter, authRoutes);
app.use('/api/user', userRoutes);
app.use('/api/wallet', walletRoutes);
app.use('/api/transactions', transactionRoutes);
app.use('/api/payment', paymentRoutes);
app.use('/api/admin', adminRoutes);

// Health check
app.get('/api/health', (_, res) => {
  res.json({ status: 'OK', timestamp: new Date().toISOString() });
});

// Error handlers
app.use(notFound);
app.use(errorHandler);

// Start server
const PORT = process.env.PORT || 5000;
server.listen(PORT, () => {
  logger.info('Server running on port %s', PORT);
});

module.exports = { app, server };