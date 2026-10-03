import axios from 'axios';
import AsyncStorage from '@react-native-async-storage/async-storage';

export const BASE_URL = 'https://srirammart-dev.dukaansarthi.com/api/v1/ecommerce';

const client = axios.create({ baseURL: BASE_URL, timeout: 15000 });

let _signOutHandler = null;
export const setSignOutHandler = (fn) => { _signOutHandler = fn; };

client.interceptors.request.use(async (config) => {
  const token = await AsyncStorage.getItem('delivery_jwt');
  if (token) config.headers['Authorization'] = token;
  return config;
});

client.interceptors.response.use(
  (res) => res,
  async (err) => {
    if (err.response?.status === 401) {
      await AsyncStorage.multiRemove(['delivery_jwt', 'delivery_agent']);
      if (_signOutHandler) _signOutHandler();
    }
    return Promise.reject(err);
  }
);

export const login = (username, password) =>
  client.post('/delivery_agent/login', { username, password });

export const getOrders = (params) =>
  client.get('/delivery_agent/orders', { params });

export const getOrderDetail = (orderId) =>
  client.get(`/delivery_agent/orders/${orderId}`);

export const markDelivered = (orderId, data) =>
  client.patch(`/delivery_agent/orders/${orderId}/mark_delivered`, data);

export const cancelOrder = (orderId, data) =>
  client.patch(`/delivery_agent/orders/${orderId}/cancel_order`, data);

export const setPaymentMethod = (orderId, data) =>
  client.patch(`/delivery_agent/orders/${orderId}/set_payment_method`, data);

export const recordCashPayment = (orderId, data) =>
  client.patch(`/delivery_agent/orders/${orderId}/record_cash_payment`, data);

export const updateLocation = (data) =>
  client.post('/delivery_agent/update_location', data);
