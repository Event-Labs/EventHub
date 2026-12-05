const express = require('express');
const reschedulingController = require('./rescheduling.controller');
const { protect } = require('../../middlewares/auth.middleware');

const customerRouter = express.Router();

customerRouter.use(protect);
customerRouter.get('/my-responses', reschedulingController.getCustomerResponses);
customerRouter.post('/responses/:responseId/accept', reschedulingController.acceptNewSchedule);
customerRouter.post('/responses/:responseId/refund', reschedulingController.requestRefund);

module.exports = customerRouter;
