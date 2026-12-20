import axios from 'axios';
import AsyncStorage from '@react-native-async-storage/async-storage';

export const BASE_URL = 'https://srirammart-dev.dukaansarthi.com/api/v1/ecommerce';

let _signOutHandler = null;
export const setSignOutHandler = (fn) => { _signOutHandler = fn; };

function createClient(timeout = 20000) {
  const c = axios.create({
    baseURL: BASE_URL,
    timeout,
    headers: { 'Cache-Control': 'no-store' },
  });

  c.interceptors.request.use(async (config) => {
    if (!config._skipAuth) {
      const token = await AsyncStorage.getItem('delivery_jwt');
      if (token) config.headers['Authorization'] = token;
    }
    return config;
  });

  c.interceptors.response.use(
    (res) => res,
    async (err) => {
      if (err.response?.status === 401) {
        await AsyncStorage.multiRemove(['delivery_jwt', 'delivery_agent']);
        if (_signOutHandler) _signOutHandler();
      }
      return Promise.reject(err);
    }
  );

  return c;
}

let client = createClient();

export const resetClient = (timeout) => { client = createClient(timeout); };

const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));

function isRetryable(err) {
  return err.code === 'ERR_NETWORK'
    || err.code === 'ECONNRESET'
    || err.code === 'ECONNABORTED'
    || err.code === 'ERR_INTERNET_DISCONNECTED'
    || (err.response == null && err.request != null);
}

async function withRetry(fn, maxRetries = 2) {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt < maxRetries && isRetryable(err)) {
        await delay(800 * (attempt + 1)); // 800ms, 1600ms
        resetClient();
      } else {
        throw err;
      }
    }
  }
}

export const login = async (username, password) => {
  resetClient(30000); // 30s — BCrypt + mobile TLS handshake can be slow
  return withRetry(() => client.post('/delivery_agent/login', { username, password }, { _skipAuth: true }));
};

export const getOrders = (params) =>
  withRetry(() => client.get('/delivery_agent/orders', { params }));

export const getOrderDetail = (orderId) =>
  withRetry(() => client.get(`/delivery_agent/orders/${orderId}`));

export const markDelivered = (orderId, data) =>
  withRetry(() => client.patch(`/delivery_agent/orders/${orderId}/mark_delivered`, data));

export const cancelOrder = (orderId, data) =>
  withRetry(() => client.patch(`/delivery_agent/orders/${orderId}/cancel_order`, data));

export const setPaymentMethod = (orderId, data) =>
  withRetry(() => client.patch(`/delivery_agent/orders/${orderId}/set_payment_method`, data));

export const recordCashPayment = (orderId, data) =>
  withRetry(() => client.patch(`/delivery_agent/orders/${orderId}/record_cash_payment`, data));

export const markTipPaid = (orderId) =>
  withRetry(() => client.post(`/orders/${orderId}/tip/pay`, {}));

export const updateLocation = (data) =>
  withRetry(() => client.post('/delivery_agent/update_location', data));

export const getProfile = () =>
  withRetry(() => client.get('/delivery_agent/profile'));

export const getSummary = () =>
  withRetry(() => client.get('/delivery_agent/summary'));

export const saveFcmToken = (userId, token) =>
  withRetry(() => client.post('/fcm/register', { user_id: userId, token }));

export const createRazorpayOrder = (amount) =>
  withRetry(() => client.post('/payment/create_order', { amount }, { _skipAuth: false }));
