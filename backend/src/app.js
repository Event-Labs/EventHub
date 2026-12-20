const net = require('net');
const dns = require('dns');
try {
  if (typeof net.setDefaultAutoSelectFamily === 'function') net.setDefaultAutoSelectFamily(false);
  if (typeof dns.setDefaultResultOrder === 'function') dns.setDefaultResultOrder('ipv4first');
} catch (e) {}

const express = require('express');
const path = require('path');
const cookieParser = require('cookie-parser');
const securityMiddlewares = require('./middlewares/security.middleware');
const gzipMiddleware = require('./middlewares/compression.middleware');
const { appLatencyMiddleware } = require('./middlewares/appLatency.middleware');
const errorMiddleware = require('./middlewares/error.middleware');
const authRoutes = require('./modules/auth/auth.routes');
const adminEventCategoryRoutes = require('./modules/admin/eventCategories.routes');
const adminOrganizerRequestRoutes = require('./modules/admin/organizerRequests.routes');
const adminSubscriptionRoutes = require('./modules/admin/subscriptions.routes');
const adminPlatformFinanceRoutes = require('./modules/admin/platformFinance.routes');
const adminUserRoutes = require('./modules/admin/users.routes');
const adminEventsRoutes = require('./modules/admin/events.routes');
const adminAnalyticsRoutes = require('./modules/admin/analytics.routes');
const adminOrganizerRoutes = require('./modules/admin/organizers.routes');
const adminProfileRoutes = require('./modules/admin/profile.routes');
const adminComplaintRoutes = require('./modules/admin/complaints.routes');
const adminDevicesRoutes = require('./modules/admin/devices.routes');
const adminServerHealthRoutes = require('./modules/admin/serverHealth.routes');
const serverHealthController = require('./modules/admin/serverHealth.controller');
const iotRoutes = require('./modules/iot/iot.routes');
const complaintRoutes = require('./modules/complaints/complaints.routes');
const organizerRequestRoutes = require('./modules/organizer-requests/organizerRequests.routes');
const feedbackRoutes = require('./modules/feedbacks/feedbacks.routes');
const organizerFeedbackRoutes = require('./modules/organizer/feedbackReport.routes');
const organizerEventsRoutes = require('./modules/organizer/organizerEvents.routes');
const organizerVenuesRoutes = require('./modules/organizer/venues.routes');
const organizerSeatMapsRoutes = require('./modules/organizer/seatMaps.routes');
const organizerSubscriptionsRoutes = require('./modules/organizer-subscriptions/organizerSubscriptions.routes');
const organizerPaymentsRoutes = require('./modules/organizer-payments/organizerPayments.routes');
const organizerOrdersRoutes = require('./modules/organizer/organizerOrders.routes');
const aiAssistantRoutes = require('./modules/ai/aiAssistant.routes');
const organizerRefundRoutes = require('./modules/refunds/organizerRefunds.routes');
const orderRoutes = require('./modules/orders/orders.routes');
const refundRoutes = require('./modules/refunds/refunds.routes');
const reschedulingRoutes = require('./modules/rescheduling/rescheduling.routes');
const paymentRoutes = require('./modules/payments/payments.routes');
const ticketRoutes = require('./modules/tickets/tickets.routes');
const staffTicketRoutes = require('./modules/tickets/staffTickets.routes');
const staffDevicesRoutes = require('./modules/staffDevices/staffDevices.routes');
const eventRoutes = require('./modules/events/events.routes');
const waitingRoomRoutes = require('./modules/waiting-room/waitingRoom.routes');
const notificationRoutes = require('./modules/notifications/notifications.routes');
const announcementRoutes = require('./modules/announcements/announcements.routes');
const platformPolicyRoutes = require('./modules/platform-policies/platformPolicies.routes');
const uploadRoutes = require('./modules/uploads/uploads.routes');
const userRoutes = require('./modules/user/user.routes');
const promotionRoutes = require('./modules/promotions/promotions.routes');
const operationsRoutes = require('./modules/operations/operations.routes');
const ApiResponse = require('./core/response/ApiResponse');

const os = require('os');
const app = express();
app.set('trust proxy', 1);
app.use((req, res, next) => {
    res.setHeader('X-Server-Id', os.hostname());
    next();
});
app.use(appLatencyMiddleware);

// Security Middlewares
securityMiddlewares(app);

// Compress large JSON payloads (skips SSE streams automatically)
app.use(gzipMiddleware);

// JSON and URL parsing
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Cookie Parser
app.use(cookieParser());

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/admin/event-categories', adminEventCategoryRoutes);
app.use('/api/admin/organizer-requests', adminOrganizerRequestRoutes);
app.use('/api/admin/subscriptions', adminSubscriptionRoutes);
app.use('/api/admin/platform-finance', adminPlatformFinanceRoutes);
app.use('/api/admin/users', adminUserRoutes);
app.use('/api/admin/events', adminEventsRoutes);
app.use('/api/admin/analytics', adminAnalyticsRoutes);
app.use('/api/admin/organizers', adminOrganizerRoutes);
app.use('/api/admin/profile', adminProfileRoutes);
app.use('/api/admin/complaints', adminComplaintRoutes);
app.use('/api/admin/devices', adminDevicesRoutes);
app.use('/api/admin/servers-health', adminServerHealthRoutes);

// IoT hardware routes (/api/iot/v1/... and /v1/... alias)
app.use('/api/iot/v1', iotRoutes);
app.use('/v1', iotRoutes);

app.use('/api/complaints', complaintRoutes);
app.use('/api/organizer-requests', organizerRequestRoutes);
app.use('/api/feedbacks', feedbackRoutes);
app.use('/api/organizer/feedback', organizerFeedbackRoutes);
app.use('/api/organizer/events', organizerEventsRoutes);
app.use('/api/organizer/venues', organizerVenuesRoutes);
app.use('/api/organizer/seat-maps', organizerSeatMapsRoutes);
app.use('/api/organizer/subscriptions', organizerSubscriptionsRoutes);
app.use('/api/organizer/payments', organizerPaymentsRoutes);
app.use('/api/organizer/orders', organizerOrdersRoutes);
app.use('/api/organizer/refunds', organizerRefundRoutes);

app.use('/api/orders', orderRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/ai-assistant', aiAssistantRoutes);
app.use('/api/refunds', refundRoutes);
app.use('/api/reschedules', reschedulingRoutes);
app.use('/api/tickets', ticketRoutes);
app.use('/api/staff/tickets', staffTicketRoutes);
app.use('/api/staff/devices', staffDevicesRoutes);
app.use('/api/events/:eventId/queue', waitingRoomRoutes);
app.use('/api/events', eventRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/announcements', announcementRoutes);
app.use('/api/platform-policies', platformPolicyRoutes);
app.use('/api/uploads', uploadRoutes);
app.use('/api/users', userRoutes);
app.use('/api/promotions', promotionRoutes);
app.use('/api/operations', operationsRoutes);

const { getRedisStatus } = require('./infrastructure/redis/redis.client');
const serverHealthService = require('./modules/admin/serverHealth.service');
const iotLiveHub = require('./modules/iot/iotLiveHub');
const env = require('./config/env');

const requireInternalKey = (req, res, next) => {
    const providedKey = req.get('x-internal-key') || '';
    const expectedKey = process.env.INTERNAL_METRICS_KEY ?? env.INTERNAL_METRICS_KEY ?? '';
    if (!serverHealthService.verifyInternalKey(providedKey, expectedKey)) {
        return res.status(403).json(ApiResponse.error('Forbidden: Invalid internal key', 403, 'AUTH_FORBIDDEN'));
    }
    return next();
};

// Internal server-to-server health & latency metrics (authenticated via x-internal-key)
app.get('/internal/metrics', serverHealthController.getInternalMetrics);

// Internal server-to-server IoT command & stream relay across LB nodes
app.get('/internal/iot/devices/:id/status', requireInternalKey, (req, res) => {
    return res.status(200).json(iotLiveHub.getLocalDeviceLiveStatus(req.params.id));
});
app.post('/internal/iot/devices/:id/command', requireInternalKey, async (req, res, next) => {
    try {
        const { commandObj, waitAckMs = 4000 } = req.body || {};
        if (!commandObj || !commandObj.command) {
            return res.status(400).json({ delivered: false, message: 'Missing commandObj' });
        }
        const data = await iotLiveHub.dispatchCommandLocalWithAck(req.params.id, commandObj, Number(waitAckMs) || 0);
        return res.status(200).json(data);
    } catch (err) {
        return next(err);
    }
});
app.get('/internal/iot/devices/:id/stream', requireInternalKey, (req, res) => {
    iotLiveHub.subscribeLocalMjpegStream(req.params.id, req, res);
});
app.get('/internal/iot/devices/:id/live-events', requireInternalKey, (req, res) => {
    iotLiveHub.subscribeLocalLiveEvents(req.params.id, req, res);
});
app.post('/internal/iot/devices/:id/scan-event', requireInternalKey, (req, res) => {
    const entry = iotLiveHub.applyScanEventLocal(req.params.id, req.body || {});
    return res.status(200).json({ success: Boolean(entry), entry });
});
app.post('/internal/iot/devices/:id/qr-box', requireInternalKey, (req, res) => {
    const box = iotLiveHub.applyQrBoxLocal(req.params.id, req.body || null);
    return res.status(200).json({ success: true, qr_box: box });
});
app.post(
    '/internal/iot/devices/:id/frame',
    requireInternalKey,
    express.raw({ type: ['image/jpeg', 'application/octet-stream'], limit: '512kb' }),
    (req, res) => {
        const frameBuf = Buffer.isBuffer(req.body) ? req.body : null;
        if (!frameBuf || frameBuf.length < 4) {
            return res.status(400).json({ success: false, message: 'Invalid JPEG frame' });
        }
        const qrBox = iotLiveHub.parseQrBoxHeader(req.get('X-Qr-Box'));
        const result = iotLiveHub.ingestStreamFrame(req.params.id, frameBuf, qrBox, true);
        return res.status(200).json({ success: true, ...result });
    },
);

// Health check
app.get('/health', (req, res) => {
    res.status(200).json(ApiResponse.success({
        server: require('os').hostname(),
        redis: getRedisStatus()
    }, 'Máy chủ đang hoạt động bình thường'));
});

// Load test script distribution endpoint (development/test only)
if (process.env.NODE_ENV !== 'production') {
    app.get('/test_300_seat_users.js', (req, res) => {
        const file = path.join(__dirname, 'simulate_300_seat_users.js');
        if (require('fs').existsSync(file)) return res.sendFile(file);
        res.status(404).send('Not found');
    });
    app.get('/k6_test_eventhub.js', (req, res) => {
        const file = path.join(__dirname, 'k6_test_eventhub.js');
        if (require('fs').existsSync(file)) return res.sendFile(file);
        res.status(404).send('Not found');
    });
}

// 404 handler
app.use((req, res, next) => {
    res.status(404).json(ApiResponse.error('Không tìm thấy chức năng yêu cầu.', 404, 'RESOURCE_NOT_FOUND'));
});

// Global Error Handler
app.use(errorMiddleware);

module.exports = app;
