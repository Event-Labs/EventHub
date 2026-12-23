const { Pool } = require('pg');
const logger = require('../../core/logger');

const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: parseInt(process.env.DB_POOL_MAX || '15', 10),
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: parseInt(process.env.DB_CONNECTION_TIMEOUT_MS || '8000', 10),
    query_timeout: parseInt(process.env.DB_QUERY_TIMEOUT_MS || '20000', 10),
    statement_timeout: parseInt(process.env.DB_STATEMENT_TIMEOUT_MS || '20000', 10),
    keepAlive: true,
    keepAliveInitialDelayMillis: 10000,
});

pool.on('error', (err) => {
    logger.error('Unexpected error on idle client', err);
    // Do not exit process, let the pool handle it
});

pool.on('connect', () => {
    logger.info('Connected to PostgreSQL database');
});

module.exports = {
    query: (text, params) => pool.query(text, params),
    getClient: () => pool.connect(),
    pool,
};
