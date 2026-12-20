import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View, Text, FlatList, TouchableOpacity, StyleSheet,
  RefreshControl, ActivityIndicator, TextInput, Alert, AppState, Vibration,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { useFocusEffect } from '@react-navigation/native';
import { getOrders, getProfile, getSummary, resetClient } from '../api/api';

const STATUS_OPTIONS = [
  { label: 'Pending', value: 'pending' },
  { label: 'History', value: 'history' },
];

function normalizeDate(value) {
  if (!value) return null;
  const cleaned = String(value).replace(/\[.*?\]$/, '');
  const d = new Date(cleaned);
  return isNaN(d.getTime()) ? null : d;
}

export default function OrdersScreen({ navigation, onLogout }) {
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [tab, setTab] = useState('pending');
  const [search, setSearch] = useState('');
  const [agent, setAgent] = useState(null);
  const [summary, setSummary] = useState({ pending_orders: 0, delivered_orders: 0, tip_collected: 0, tip_pending: 0 });
  const knownOrderIds = useRef(new Set());
  const pollRef = useRef(null);

  useEffect(() => {
    AsyncStorage.getItem('delivery_agent').then(v => v && setAgent(JSON.parse(v)));
    // Defer slightly so navigation stack settles before the first API call
    setTimeout(fetchSummary, 500);
  }, []);

  // Refresh summary whenever screen comes into focus (e.g. returning from OrderDetail)
  useFocusEffect(
    useCallback(() => {
      fetchSummary();
    }, [])
  );

  const fetchSummary = async () => {
    try {
      const res = await getSummary();
      if (res.data) setSummary(res.data);
    } catch (_) {
      // Retry once after 2s — first-mount call can race with navigation animation
      setTimeout(async () => {
        try {
          const res = await getSummary();
          if (res.data) setSummary(res.data);
        } catch (__) {}
      }, 2000);
    }
  };

  const appStateRef = useRef(AppState.currentState);
  useEffect(() => {
    const sub = AppState.addEventListener('change', async (nextState) => {
      if (appStateRef.current.match(/inactive|background/) && nextState === 'active') {
        try {
          const res = await getProfile();
          const fresh = res.data;
          const stored = await AsyncStorage.getItem('delivery_agent');
          const parsed = stored ? JSON.parse(stored) : {};
          const updated = { ...parsed, name: fresh.name, username: fresh.username };
          await AsyncStorage.setItem('delivery_agent', JSON.stringify(updated));
          setAgent(updated);
        } catch (_) {}
      }
      appStateRef.current = nextState;
    });
    return () => sub.remove();
  }, []);

  const alertNewOrders = useCallback(async (newOrders) => {
    Vibration.vibrate([0, 300, 150, 300, 150, 300]);
    await Notifications.scheduleNotificationAsync({
      content: {
        title: '🛵 New Order!',
        body: `${newOrders.length} new order${newOrders.length > 1 ? 's' : ''} assigned to you`,
        sound: true,
        priority: Notifications.AndroidNotificationPriority.MAX,
      },
      trigger: null,
    });
  }, []);

  const fetchOrders = useCallback(async (showLoader = true, silent = false) => {
    if (showLoader) setLoading(true);
    try {
      const params = { status: tab };
      const res = await getOrders(params);
      const fetched = res.data?.orders ?? [];
      setOrders(fetched);

      if (tab === 'pending' && !silent) {
        const newOnes = fetched.filter(o => !knownOrderIds.current.has(o.id));
        if (knownOrderIds.current.size > 0 && newOnes.length > 0) {
          alertNewOrders(newOnes);
        }
        knownOrderIds.current = new Set(fetched.map(o => o.id));
      }
    } catch (err) {
      if (err.response?.status !== 401) Alert.alert('Error', 'Failed to load orders');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [tab, alertNewOrders]);

  // Initial load (silent = no alert on first fetch)
  useEffect(() => {
    knownOrderIds.current = new Set();
    fetchOrders(true, true);
  }, [fetchOrders]);

  // Poll every 20s for new pending orders + refresh KPI summary
  useEffect(() => {
    pollRef.current = setInterval(() => {
      if (tab === 'pending') fetchOrders(false, false);
      fetchSummary();
    }, 20000);
    return () => clearInterval(pollRef.current);
  }, [tab, fetchOrders]);

  const handleLogout = async () => {
    Alert.alert('Logout', 'Are you sure?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Logout', style: 'destructive', onPress: async () => {
          await AsyncStorage.multiRemove(['delivery_jwt', 'delivery_agent']);
          resetClient();
          onLogout();
        }
      }
    ]);
  };

  const filtered = orders.filter(o => {
    if (!search) return true;
    const s = search.toLowerCase();
    return (
      String(o.id).includes(s) ||
      o.customer?.name?.toLowerCase().includes(s) ||
      o.customer?.phone_number?.includes(s)
    );
  });

  const renderOrder = ({ item: o }) => (
    <TouchableOpacity
      style={styles.card}
      onPress={() => tab === 'pending' && navigation.navigate('OrderDetail', { orderId: o.id })}
      activeOpacity={tab === 'pending' ? 0.7 : 1}
    >
      <View style={styles.cardHeader}>
        <View style={{ flex: 1 }}>
          <Text style={styles.orderId}>#{o.id}</Text>
          <Text style={styles.customerName}>{o.customer?.name || '—'}</Text>
          <Text style={styles.phone}>{o.customer?.phone_number || ''}</Text>
        </View>
        <View style={{ alignItems: 'flex-end' }}>
          <Text style={styles.amount}>₹{parseFloat(o.total_price || 0).toFixed(2)}</Text>
          <View style={[styles.badge, tab === 'history' && styles.badgeHistory]}>
            <Text style={styles.badgeText}>
              {tab === 'pending' ? 'Out for delivery' : (o.order_status || 'done').toUpperCase()}
            </Text>
          </View>
        </View>
      </View>

      {o.shipping_address && (
        <Text style={styles.address} numberOfLines={2}>
          📍 {[o.shipping_address.flat_no, o.shipping_address.landmark, o.shipping_address.city, o.shipping_address.state].filter(Boolean).join(', ')}
        </Text>
      )}

      <View style={styles.cardFooter}>
        <Text style={styles.meta}>
          {tab === 'pending' ? 'Ordered: ' : 'Delivered: '}
          {normalizeDate(tab === 'pending' ? o.created_at : o.order_fulfilled_date)
            ?.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) ?? '—'}
        </Text>
        <Text style={[styles.payMode, o.payment_mode === 'cash_on_delivery' && styles.codBadge]}>
          {o.payment_mode === 'cash_on_delivery' ? 'COD' : 'Paid'}
        </Text>
      </View>
    </TouchableOpacity>
  );

  return (
    <View style={styles.root}>
      {/* Header */}
      <View style={styles.header}>
        <View>
          <Text style={styles.brand}>Sriram<Text style={styles.green}>mart</Text></Text>
          <Text style={styles.agentName}>{agent?.name || 'Delivery Agent'}</Text>
        </View>
        <TouchableOpacity onPress={handleLogout} style={styles.logoutBtn}>
          <Text style={styles.logoutText}>Logout</Text>
        </TouchableOpacity>
      </View>

      {/* Summary Cards */}
      <View style={styles.summaryRow}>
        <View style={[styles.summaryCard, { borderLeftColor: '#f97316' }]}>
          <Text style={styles.summaryLabel}>Pending</Text>
          <Text style={[styles.summaryValue, { color: '#f97316' }]}>{summary.pending_orders}</Text>
        </View>
        <View style={[styles.summaryCard, { borderLeftColor: '#16a34a' }]}>
          <Text style={styles.summaryLabel}>Delivered</Text>
          <Text style={[styles.summaryValue, { color: '#16a34a' }]}>{summary.delivered_orders}</Text>
        </View>
        <View style={[styles.summaryCard, { borderLeftColor: '#2563eb' }]}>
          <Text style={styles.summaryLabel}>Tip Got</Text>
          <Text style={[styles.summaryValue, { color: '#2563eb' }]}>₹{parseFloat(summary.tip_collected || 0).toFixed(0)}</Text>
        </View>
        <View style={[styles.summaryCard, { borderLeftColor: '#eab308' }]}>
          <Text style={styles.summaryLabel}>Tip Due</Text>
          <Text style={[styles.summaryValue, { color: '#eab308' }]}>₹{parseFloat(summary.tip_pending || 0).toFixed(0)}</Text>
        </View>
      </View>

      {/* Tabs */}
      <View style={styles.tabs}>
        {STATUS_OPTIONS.map(opt => (
          <TouchableOpacity
            key={opt.value}
            style={[styles.tab, tab === opt.value && styles.tabActive]}
            onPress={() => setTab(opt.value)}
          >
            <Text style={[styles.tabText, tab === opt.value && styles.tabTextActive]}>
              {opt.label}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      {/* Search */}
      <View style={styles.searchRow}>
        <TextInput
          style={styles.search}
          value={search}
          onChangeText={setSearch}
          placeholder="Search by name, phone, order #"
          clearButtonMode="always"
        />
      </View>

      {loading
        ? <ActivityIndicator size="large" color="#F5B800" style={{ marginTop: 60 }} />
        : (
          <FlatList
            data={filtered}
            keyExtractor={item => String(item.id)}
            renderItem={renderOrder}
            contentContainerStyle={styles.list}
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={() => { setRefreshing(true); fetchOrders(false); fetchSummary(); }}
                colors={['#F5B800']}
              />
            }
            ListEmptyComponent={
              <View style={styles.empty}>
                <Text style={styles.emptyIcon}>📦</Text>
                <Text style={styles.emptyText}>
                  {tab === 'pending' ? 'No pending deliveries' : 'No delivery history'}
                </Text>
              </View>
            }
          />
        )
      }
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#f5f5f5' },
  header: {
    backgroundColor: '#F5B800',
    paddingTop: 52,
    paddingBottom: 16,
    paddingHorizontal: 20,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  brand: { fontSize: 22, fontWeight: '900', color: '#111' },
  green: { color: '#1a5c2e' },
  agentName: { fontSize: 12, color: '#333', marginTop: 2 },
  logoutBtn: {
    backgroundColor: 'rgba(0,0,0,0.12)',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 20,
  },
  logoutText: { fontSize: 13, fontWeight: '700', color: '#111' },
  summaryRow: {
    flexDirection: 'row',
    paddingHorizontal: 10,
    paddingVertical: 10,
    gap: 8,
    backgroundColor: '#f9fafb',
  },
  summaryCard: {
    flex: 1,
    backgroundColor: '#fff',
    borderRadius: 10,
    borderLeftWidth: 4,
    paddingVertical: 8,
    paddingHorizontal: 8,
    elevation: 1,
  },
  summaryLabel: { fontSize: 10, color: '#6b7280', marginBottom: 2 },
  summaryValue: { fontSize: 18, fontWeight: '700' },
  tabs: {
    flexDirection: 'row',
    backgroundColor: '#fff',
    borderBottomWidth: 1,
    borderColor: '#eee',
  },
  tab: { flex: 1, paddingVertical: 14, alignItems: 'center' },
  tabActive: { borderBottomWidth: 3, borderColor: '#F5B800' },
  tabText: { fontSize: 14, fontWeight: '600', color: '#999' },
  tabTextActive: { color: '#111' },
  searchRow: { backgroundColor: '#fff', paddingHorizontal: 16, paddingVertical: 10 },
  search: {
    backgroundColor: '#f5f5f5',
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 14,
  },
  list: { padding: 12, gap: 10 },
  card: {
    backgroundColor: '#fff',
    borderRadius: 14,
    padding: 14,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.08,
    shadowRadius: 4,
    elevation: 2,
  },
  cardHeader: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: 8 },
  orderId: { fontSize: 11, color: '#999' },
  customerName: { fontSize: 15, fontWeight: '700', color: '#111', marginTop: 2 },
  phone: { fontSize: 12, color: '#555', marginTop: 2 },
  amount: { fontSize: 17, fontWeight: '800', color: '#111' },
  badge: {
    backgroundColor: '#fff3cd',
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 3,
    marginTop: 6,
  },
  badgeHistory: { backgroundColor: '#d4edda' },
  badgeText: { fontSize: 10, fontWeight: '700', color: '#555' },
  address: { fontSize: 12, color: '#666', marginBottom: 8 },
  cardFooter: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  meta: { fontSize: 11, color: '#999' },
  payMode: { fontSize: 11, fontWeight: '700', color: '#1a5c2e', backgroundColor: '#e8f5e9', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6 },
  codBadge: { color: '#b45309', backgroundColor: '#fef3c7' },
  empty: { alignItems: 'center', marginTop: 80 },
  emptyIcon: { fontSize: 48 },
  emptyText: { fontSize: 16, color: '#999', marginTop: 12 },
});
