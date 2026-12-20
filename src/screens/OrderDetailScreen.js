import React, { useState, useEffect, useRef } from 'react';
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity,
  Alert, ActivityIndicator, TextInput, Modal, Image, Linking,
} from 'react-native';
import * as Location from 'expo-location';
import * as ImagePicker from 'expo-image-picker';
import * as Notifications from 'expo-notifications';
import { getOrderDetail, markDelivered, cancelOrder, setPaymentMethod, recordCashPayment, updateLocation, createRazorpayOrder, markTipPaid } from '../api/api';
import RazorpayCheckout from 'react-native-razorpay';

function normalizeDate(value) {
  if (!value) return null;
  const cleaned = String(value).replace(/\[.*?\]$/, '');
  const d = new Date(cleaned);
  return isNaN(d.getTime()) ? null : d;
}

export default function OrderDetailScreen({ route, navigation }) {
  const { orderId } = route.params;
  const [order, setOrder] = useState(null);
  const [loading, setLoading] = useState(true);
  const [tracking, setTracking] = useState(false);
  const [gpsStatus, setGpsStatus] = useState('');
  const locationWatchRef = useRef(null);
  const locationIntervalRef = useRef(null);
  const tipPollRef = useRef(null);
  const knownTipAmount = useRef(null);

  // Payment state
  const [payMethod, setPayMethod] = useState('');
  const [cashAmount, setCashAmount] = useState('');
  const [receiverName, setReceiverName] = useState('');
  const [savingPayment, setSavingPayment] = useState(false);
  const [paymentSaved, setPaymentSaved] = useState(false);
  const [upiPaid, setUpiPaid] = useState(false);
  const [upiLoading, setUpiLoading] = useState(false);

  // Action modals
  const [showDeliveredModal, setShowDeliveredModal] = useState(false);
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [deliveryNotes, setDeliveryNotes] = useState('');
  const [cancelReason, setCancelReason] = useState('');
  const [proofImage, setProofImage] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    fetchOrder();
    // Poll order detail every 15s to catch tip updates from customer
    tipPollRef.current = setInterval(() => silentRefreshOrder(), 15000);
    return () => {
      stopTracking();
      if (tipPollRef.current) clearInterval(tipPollRef.current);
    };
  }, [orderId]);

  const fetchOrder = async () => {
    setLoading(true);
    try {
      const res = await getOrderDetail(orderId);
      const o = res.data?.data || res.data;
      setOrder(o);
      knownTipAmount.current = parseFloat(o?.tip_amount || 0);
      // If payment already recorded on backend, mark as saved and pre-fill method
      const ps = (o?.payment_status || '').toLowerCase();
      const alreadyPaid = ps === 'paid' || ps === 'paid_offline' || ps === 'paid_online';
      if (alreadyPaid) {
        setPaymentSaved(true);
        const mode = (o?.payment_mode || '').toLowerCase();
        if (mode.includes('upi') || mode.includes('online') || ps === 'paid_online') {
          setPayMethod('upi');
          setUpiPaid(true);
        } else if (mode.includes('cash') || mode.includes('cod')) {
          setPayMethod('cash');
        }
      }
    } catch (err) {
      Alert.alert('Error', 'Failed to load order');
      navigation.goBack();
    } finally {
      setLoading(false);
    }
  };

  const silentRefreshOrder = async () => {
    try {
      const res = await getOrderDetail(orderId);
      const o = res.data?.data || res.data;
      const newTip = parseFloat(o?.tip_amount || 0);
      const prevTip = knownTipAmount.current ?? 0;
      // Notify delivery agent when customer adds or increases tip
      if (newTip > prevTip && newTip > 0) {
        knownTipAmount.current = newTip;
        await Notifications.scheduleNotificationAsync({
          content: {
            title: '🎉 Customer added a tip!',
            body: `₹${newTip.toFixed(0)} tip on Order #${orderId} — ${o?.tip_payment_method === 'cash' ? 'collect in cash' : 'paid via UPI'}`,
            sound: true,
            priority: Notifications.AndroidNotificationPriority.HIGH,
          },
          trigger: null,
        });
      } else {
        knownTipAmount.current = newTip;
      }
      setOrder(o);
    } catch (_) {}
  };

  const isTrackable = () => {
    const s = order?.order_status?.toLowerCase();
    return s === 'shipped' || s === 'out for delivery' || s === 'in progress';
  };

  const startTracking = async () => {
    const { status } = await Location.requestForegroundPermissionsAsync();
    if (status !== 'granted') {
      Alert.alert('Permission Denied', 'Location permission is required for tracking.');
      return;
    }
    setTracking(true);
    setGpsStatus('Getting location…');

    // Send location every 5 seconds
    locationIntervalRef.current = setInterval(async () => {
      try {
        const loc = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
        const { latitude, longitude, heading, speed } = loc.coords;
        await updateLocation({
          order_id: orderId,
          lat: latitude,
          lng: longitude,
          heading: heading || null,
          speed_kmh: speed != null ? Math.round(speed * 3.6) : null,
        });
        setGpsStatus(`Live • ${latitude.toFixed(4)}, ${longitude.toFixed(4)}`);
      } catch {
        setGpsStatus('GPS error — retrying…');
      }
    }, 5000);
  };

  const stopTracking = () => {
    if (locationIntervalRef.current) {
      clearInterval(locationIntervalRef.current);
      locationIntervalRef.current = null;
    }
    if (locationWatchRef.current) {
      locationWatchRef.current.remove();
      locationWatchRef.current = null;
    }
    setTracking(false);
    setGpsStatus('');
  };

  const pickImage = async () => {
    const { status } = await ImagePicker.requestCameraPermissionsAsync();
    if (status !== 'granted') {
      Alert.alert('Permission Denied', 'Camera permission required.');
      return;
    }
    const result = await ImagePicker.launchCameraAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      quality: 0.7,
      base64: true,
    });
    if (!result.canceled) {
      setProofImage(result.assets[0]);
    }
  };

  const handleUpiPayment = async () => {
    setUpiLoading(true);
    try {
      const amount = parseFloat(order?.total_price || 0);
      const res = await createRazorpayOrder(amount);
      const { razorpay_key_id, razorpay_order, name } = res.data;
      const options = {
        description: `Order #${order.id}`,
        currency: 'INR',
        key: razorpay_key_id,
        amount: razorpay_order.amount,
        order_id: razorpay_order.id,
        name: name || 'SriramMart',
        prefill: { contact: order.customer?.phone_number || '' },
        theme: { color: '#F5B800' },
      };
      await RazorpayCheckout.open(options);
      // Payment success — auto-record payment method in backend
      setUpiPaid(true);
      try {
        await setPaymentMethod(orderId, { payment_method: 'upi' });
        setPaymentSaved(true);
      } catch (_) {}
      Alert.alert('Payment Received', 'UPI payment completed successfully.');
    } catch (err) {
      if (err.code !== 2) { // code 2 = user cancelled
        const msg = err.response?.data?.message || err.description || err.message || 'Payment could not be completed.';
        Alert.alert('Payment Failed', msg);
      }
    } finally {
      setUpiLoading(false);
    }
  };

  const cashTipToCollect = () => {
    if (order?.tip_payment_method === 'cash' && order?.tip_payment_status !== 'paid') {
      return parseFloat(order?.tip_amount || 0);
    }
    return 0;
  };

  const totalToCollect = () => {
    return parseFloat(order?.total_price || 0) + cashTipToCollect();
  };

  const handleSavePayment = async () => {
    if (!payMethod) { Alert.alert('Error', 'Select payment method'); return; }
    if (payMethod === 'cash') {
      if (!receiverName.trim()) { Alert.alert('Error', 'Enter receiver name'); return; }
      const received = parseFloat(cashAmount) || 0;
      const expected = totalToCollect();
      if (received < expected) {
        const tip = cashTipToCollect();
        const baseTotal = parseFloat(order?.total_price || 0);
        Alert.alert(
          'Insufficient Cash',
          tip > 0
            ? `Collect ₹${baseTotal.toFixed(2)} (order) + ₹${tip.toFixed(2)} (tip) = ₹${expected.toFixed(2)} total.`
            : `Order total is ₹${expected.toFixed(2)}. Enter the full amount received.`
        );
        return;
      }
    }
    setSavingPayment(true);
    try {
      await setPaymentMethod(orderId, { payment_method: payMethod });
      if (payMethod === 'cash') {
        await recordCashPayment(orderId, {
          cash_received_amount: parseFloat(cashAmount) || 0,
          receiver_name: receiverName.trim(),
        });
        if (order?.tip_payment_method === 'cash' && parseFloat(order?.tip_amount || 0) > 0) {
          await markTipPaid(orderId);
        }
      }
      setPaymentSaved(true);
      Alert.alert('Saved', 'Payment recorded.');
    } catch (err) {
      Alert.alert('Error', err.response?.data?.message || 'Failed to save payment');
    } finally {
      setSavingPayment(false);
    }
  };

  const handleMarkDelivered = async () => {
    if (isCOD) {
      if (!payMethod) {
        Alert.alert('Select Payment', 'Select Cash or UPI before marking as delivered.');
        return;
      }
      if (payMethod === 'cash' && !paymentSaved) {
        const received = parseFloat(cashAmount) || 0;
        const expected = totalToCollect();
        if (received < expected) {
          Alert.alert(
            'Insufficient Cash',
            `Need ₹${expected.toFixed(2)} but received ₹${received.toFixed(2)}. Collect full amount first.`,
            [{ text: 'OK' }]
          );
          return;
        }
      }
      if (payMethod === 'upi' && !upiPaid) {
        Alert.alert('UPI Payment Pending', 'Complete UPI payment before marking as delivered.');
        return;
      }
    }
    setSubmitting(true);
    stopTracking();
    try {
      const body = { delivery_notes: deliveryNotes };
      if (proofImage?.base64) body.delivery_image = proofImage.base64;
      await markDelivered(orderId, body);
      Alert.alert('✅ Delivered', 'Order marked as delivered!', [
        { text: 'OK', onPress: () => navigation.goBack() }
      ]);
    } catch (err) {
      Alert.alert('Error', err.response?.data?.message || 'Failed to mark delivered');
    } finally {
      setSubmitting(false);
      setShowDeliveredModal(false);
    }
  };

  const handleCancel = async () => {
    if (!cancelReason.trim()) { Alert.alert('Error', 'Enter cancellation reason'); return; }
    setSubmitting(true);
    stopTracking();
    try {
      await cancelOrder(orderId, { cancellation_reason: cancelReason.trim() });
      Alert.alert('Cancelled', 'Order cancelled.', [
        { text: 'OK', onPress: () => navigation.goBack() }
      ]);
    } catch (err) {
      Alert.alert('Error', err.response?.data?.message || 'Failed to cancel');
    } finally {
      setSubmitting(false);
      setShowCancelModal(false);
    }
  };

  if (loading) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator size="large" color="#F5B800" />
      </View>
    );
  }

  if (!order) return null;

  const isCOD = ['cash_on_delivery', 'cod', 'cash on delivery'].includes(
    (order.payment_mode || '').toLowerCase().trim()
  );

  return (
    <View style={styles.root}>
      {/* Live tracking status bar */}
      {tracking && (
        <View style={styles.trackBar}>
          <View style={styles.trackDot} />
          <Text style={styles.trackText}>Live Location Sharing Active • {gpsStatus}</Text>
        </View>
      )}

      <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
        {/* Order header */}
        <View style={styles.section}>
          <View style={styles.orderHeaderRow}>
            <Text style={styles.orderTitle}>Order #{order.id}</Text>
            <Text style={styles.orderAmount}>₹{parseFloat(order.total_price || 0).toFixed(2)}</Text>
          </View>
          <View style={styles.statusBadge}>
            <Text style={styles.statusBadgeText}>{order.order_status}</Text>
          </View>
          {isCOD && (
            <View style={styles.codTag}>
              <Text style={styles.codTagText}>💰 Cash on Delivery</Text>
            </View>
          )}
        </View>

        {/* GPS Tracking */}
        {isTrackable() && (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>GPS Tracking</Text>
            <TouchableOpacity
              style={[styles.trackBtn, tracking && styles.trackBtnStop]}
              onPress={tracking ? stopTracking : startTracking}
            >
              <Text style={styles.trackBtnText}>
                {tracking ? '⏹ Stop Tracking' : '▶ Start Tracking'}
              </Text>
            </TouchableOpacity>
          </View>
        )}

        {/* Customer */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Customer</Text>
          <Text style={styles.fieldLabel}>Name</Text>
          <Text style={styles.fieldValue}>{order.customer?.name || '—'}</Text>
          <Text style={styles.fieldLabel}>Phone</Text>
          <Text style={styles.fieldValue}>{order.customer?.phone_number || '—'}</Text>
        </View>

        {/* Delivery Address */}
        {order.shipping_address && (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Delivery Address</Text>
            {order.shipping_address.flat_no ? (
              <Text style={styles.fieldValue}>
                {order.shipping_address.flat_no}
                {order.shipping_address.floor ? `, ${order.shipping_address.floor} Floor` : ''}
              </Text>
            ) : null}
            {order.shipping_address.area ? (
              <Text style={styles.addressLine}>{order.shipping_address.area}</Text>
            ) : null}
            {order.shipping_address.landmark ? (
              <Text style={styles.addressLine}>Near: {order.shipping_address.landmark}</Text>
            ) : null}
            <Text style={styles.addressLine}>
              {[
                order.shipping_address.city,
                order.shipping_address.state,
                order.shipping_address.zip_code,
              ].filter(Boolean).join(', ')}
            </Text>

            {/* Static map pin preview */}
            {order.shipping_address.latitude && order.shipping_address.longitude && (() => {
              const lat = order.shipping_address.latitude;
              const lng = order.shipping_address.longitude;
              const mapUrl = `https://staticmap.openstreetmap.de/staticmap.php?center=${lat},${lng}&zoom=15&size=400x180&markers=${lat},${lng},red-pushpin`;
              return (
                <TouchableOpacity
                  activeOpacity={0.85}
                  onPress={() => {
                    const destination = `${lat},${lng}`;
                    const url = `https://www.google.com/maps/dir/?api=1&destination=${destination}&travelmode=driving`;
                    Linking.openURL(url).catch(() => Alert.alert('Error', 'Could not open Maps'));
                  }}
                >
                  <Image
                    source={{ uri: mapUrl }}
                    style={styles.mapPreview}
                    resizeMode="cover"
                  />
                  <View style={styles.mapOverlay}>
                    <Text style={styles.mapOverlayText}>📍 {parseFloat(lat).toFixed(5)}, {parseFloat(lng).toFixed(5)}</Text>
                    <Text style={styles.mapOverlayHint}>Tap map to navigate</Text>
                  </View>
                </TouchableOpacity>
              );
            })()}

            <TouchableOpacity
              style={styles.navigateBtn}
              onPress={() => {
                const addr = [
                  order.shipping_address.flat_no,
                  order.shipping_address.floor ? order.shipping_address.floor + ' Floor' : null,
                  order.shipping_address.area,
                  order.shipping_address.landmark,
                  order.shipping_address.city,
                  order.shipping_address.state,
                  order.shipping_address.zip_code,
                ].filter(Boolean).join(', ');
                const lat = order.shipping_address.latitude;
                const lng = order.shipping_address.longitude;
                const destination = (lat && lng)
                  ? `${lat},${lng}`
                  : encodeURIComponent(addr);
                const url = `https://www.google.com/maps/dir/?api=1&destination=${destination}&travelmode=driving`;
                Linking.openURL(url).catch(() => Alert.alert('Error', 'Could not open Maps'));
              }}
            >
              <Text style={styles.navigateBtnText}>🗺️ Navigate to Customer</Text>
            </TouchableOpacity>
          </View>
        )}

        {/* Items */}
        {order.order_items?.length > 0 && (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Items</Text>
            {order.order_items.map((item, i) => (
              <View key={i} style={styles.itemRow}>
                <Text style={styles.itemName} numberOfLines={2}>{item.name}</Text>
                <Text style={styles.itemQty}>×{item.quantity}</Text>
                <Text style={styles.itemPrice}>₹{(parseFloat(item.price || 0) * item.quantity).toFixed(2)}</Text>
              </View>
            ))}
            {parseFloat(order.tip_amount || 0) > 0 && (
              <View style={[styles.totalRow, {
                backgroundColor: order.tip_payment_status === 'paid' ? '#f0fdf4' : '#fff7ed',
              }]}>
                <Text style={[styles.totalLabel, {
                  color: order.tip_payment_status === 'paid' ? '#16a34a' : '#ea580c',
                }]}>
                  {order.tip_payment_status === 'paid'
                    ? '✅ Tip (UPI received)'
                    : order.tip_payment_method === 'cash'
                      ? '💰 Tip (collect cash)'
                      : '🎁 Tip (for you)'}
                </Text>
                <Text style={[styles.totalValue, {
                  color: order.tip_payment_status === 'paid' ? '#16a34a' : '#ea580c',
                }]}>₹{parseFloat(order.tip_amount).toFixed(2)}</Text>
              </View>
            )}
            <View style={styles.totalRow}>
              <Text style={styles.totalLabel}>Total</Text>
              <Text style={styles.totalValue}>₹{parseFloat(order.total_price || 0).toFixed(2)}</Text>
            </View>
          </View>
        )}

        {/* Payment Status — always shown when trackable */}
        {isTrackable() && (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Payment</Text>

            {/* Non-COD: online payment already received */}
            {!isCOD && (
              <View style={[styles.upiPaidBadge, { marginTop: 4 }]}>
                <Text style={styles.upiPaidText}>
                  ✅ Paid Online — ₹{parseFloat(order?.total_price || 0).toFixed(2)}
                </Text>
                <Text style={[styles.fieldLabel, { marginTop: 4, textAlign: 'center' }]}>
                  {order?.payment_mode || 'Online'}
                </Text>
              </View>
            )}

            {/* COD: payment already recorded (from backend or just saved) */}
            {isCOD && paymentSaved && (
              <>
                <View style={[styles.upiPaidBadge, { marginTop: 4 }]}>
                  <Text style={styles.upiPaidText}>
                    ✅ Payment Collected — ₹{parseFloat(order?.total_price || 0).toFixed(2)}
                  </Text>
                  <Text style={[styles.fieldLabel, { marginTop: 4, textAlign: 'center' }]}>
                    {payMethod === 'upi' ? 'via UPI' : payMethod === 'cash' ? 'via Cash' : ''}
                  </Text>
                </View>
                {parseFloat(order?.tip_amount || 0) > 0 && (
                  <View style={[styles.upiPaidBadge, { marginTop: 8, backgroundColor: order?.tip_payment_status === 'paid' ? '#f0fdf4' : '#fff7ed' }]}>
                    <Text style={[styles.upiPaidText, { color: order?.tip_payment_status === 'paid' ? '#16a34a' : '#ea580c' }]}>
                      {order?.tip_payment_status === 'paid'
                        ? `✅ Tip ₹${parseFloat(order.tip_amount).toFixed(2)} — received via UPI`
                        : `💰 Tip ₹${parseFloat(order.tip_amount).toFixed(2)} — collected in cash`}
                    </Text>
                  </View>
                )}
              </>
            )}

            {/* COD: payment not yet collected — show collection form */}
            {isCOD && !paymentSaved && (
              <>
                <View style={styles.payMethods}>
                  {['cash', 'upi'].map(m => (
                    <TouchableOpacity
                      key={m}
                      style={[styles.payMethodBtn, payMethod === m && styles.payMethodBtnActive]}
                      onPress={() => setPayMethod(m)}
                    >
                      <Text style={[styles.payMethodText, payMethod === m && styles.payMethodTextActive]}>
                        {m === 'cash' ? '💵 Cash' : '📱 UPI'}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
                {payMethod === 'cash' && (
                  <>
                    {cashTipToCollect() > 0 && (
                      <View style={{ backgroundColor: '#fff7ed', borderRadius: 10, padding: 10, marginBottom: 8 }}>
                        <Text style={{ color: '#ea580c', fontSize: 13, fontWeight: '700' }}>
                          💰 Collect tip in cash: ₹{cashTipToCollect().toFixed(2)}
                        </Text>
                        <Text style={{ color: '#92400e', fontSize: 11, marginTop: 2 }}>
                          Total to collect: ₹{parseFloat(order?.total_price || 0).toFixed(2)} + ₹{cashTipToCollect().toFixed(2)} = ₹{totalToCollect().toFixed(2)}
                        </Text>
                      </View>
                    )}
                    <Text style={styles.fieldLabel}>
                      Amount Received {cashTipToCollect() > 0 ? `(₹${totalToCollect().toFixed(2)} total)` : ''}
                    </Text>
                    <TextInput
                      style={styles.input}
                      value={cashAmount}
                      onChangeText={setCashAmount}
                      keyboardType="numeric"
                      placeholder={`₹${totalToCollect().toFixed(2)}`}
                    />
                    <Text style={styles.fieldLabel}>Received By</Text>
                    <TextInput
                      style={styles.input}
                      value={receiverName}
                      onChangeText={setReceiverName}
                      placeholder="Receiver name"
                    />
                  </>
                )}
                {payMethod === 'upi' && (
                  <View style={styles.upiQrContainer}>
                    <Text style={styles.upiQrAmount}>₹{parseFloat(order?.total_price || 0).toFixed(2)}</Text>
                    {upiPaid ? (
                      <View style={styles.upiPaidBadge}>
                        <Text style={styles.upiPaidText}>✅ UPI Payment Received</Text>
                      </View>
                    ) : (
                      <TouchableOpacity
                        style={[styles.upiPayBtn, upiLoading && { opacity: 0.6 }]}
                        onPress={handleUpiPayment}
                        disabled={upiLoading}
                      >
                        {upiLoading
                          ? <ActivityIndicator color="#fff" />
                          : <Text style={styles.upiPayBtnText}>📱 Collect UPI Payment</Text>
                        }
                      </TouchableOpacity>
                    )}
                    <Text style={styles.upiQrHint}>Opens Razorpay — customer pays via UPI / QR</Text>
                  </View>
                )}
                {!(payMethod === 'upi' && upiPaid) && (
                  <TouchableOpacity
                    style={[styles.saveBtn, savingPayment && styles.saveBtnDisabled]}
                    onPress={handleSavePayment}
                    disabled={savingPayment}
                  >
                    {savingPayment
                      ? <ActivityIndicator color="#111" />
                      : <Text style={styles.saveBtnText}>Save Payment</Text>
                    }
                  </TouchableOpacity>
                )}
              </>
            )}
          </View>
        )}

        {/* Actions */}
        {isTrackable() && (
          <View style={[styles.section, styles.actionsRow]}>
            <TouchableOpacity
              style={[styles.deliveredBtn, isCOD && !payMethod && styles.deliveredBtnDisabled]}
              onPress={() => setShowDeliveredModal(true)}
              disabled={isCOD && !payMethod}
            >
              <Text style={styles.deliveredBtnText}>✅ Mark Delivered</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.cancelBtn}
              onPress={() => setShowCancelModal(true)}
            >
              <Text style={styles.cancelBtnText}>✖ Cancel</Text>
            </TouchableOpacity>
          </View>
        )}

        <View style={{ height: 40 }} />
      </ScrollView>

      {/* Mark Delivered Modal */}
      <Modal visible={showDeliveredModal} animationType="slide" transparent>
        <View style={styles.modalOverlay}>
          <View style={styles.modal}>
            <Text style={styles.modalTitle}>Mark as Delivered</Text>
            <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
              <TouchableOpacity style={styles.cameraBtn} onPress={pickImage}>
                <Text style={styles.cameraBtnText}>📷 Take Delivery Photo</Text>
              </TouchableOpacity>
              {proofImage && (
                <Image source={{ uri: proofImage.uri }} style={styles.proofImage} />
              )}

              <Text style={styles.fieldLabel}>Delivery Notes (optional)</Text>
              <TextInput
                style={[styles.input, styles.textarea]}
                value={deliveryNotes}
                onChangeText={setDeliveryNotes}
                placeholder="Any notes..."
                multiline
                numberOfLines={3}
              />

              <TouchableOpacity
                style={[styles.deliveredBtn, { flex: 0, marginTop: 12 }, submitting && { opacity: 0.6 }]}
                onPress={handleMarkDelivered}
                disabled={submitting}
              >
                {submitting
                  ? <ActivityIndicator color="#111" />
                  : <Text style={styles.deliveredBtnText}>Confirm Delivered</Text>
                }
              </TouchableOpacity>
              <TouchableOpacity style={styles.closeModalBtn} onPress={() => setShowDeliveredModal(false)}>
                <Text style={styles.closeModalText}>Cancel</Text>
              </TouchableOpacity>
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Cancel Order Modal */}
      <Modal visible={showCancelModal} animationType="slide" transparent>
        <View style={styles.modalOverlay}>
          <View style={styles.modal}>
            <Text style={styles.modalTitle}>Cancel Order</Text>
            <Text style={styles.fieldLabel}>Reason *</Text>
            <TextInput
              style={[styles.input, styles.textarea]}
              value={cancelReason}
              onChangeText={setCancelReason}
              placeholder="Why cancelling this order?"
              multiline
              numberOfLines={3}
            />
            <TouchableOpacity
              style={[styles.cancelBtn, { paddingVertical: 14 }, submitting && { opacity: 0.6 }]}
              onPress={handleCancel}
              disabled={submitting}
            >
              {submitting
                ? <ActivityIndicator color="#fff" />
                : <Text style={[styles.cancelBtnText, { color: '#fff' }]}>Confirm Cancel</Text>
              }
            </TouchableOpacity>
            <TouchableOpacity style={styles.closeModalBtn} onPress={() => setShowCancelModal(false)}>
              <Text style={styles.closeModalText}>Go Back</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#f5f5f5' },
  centered: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  trackBar: {
    backgroundColor: '#0c831f',
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 8,
    gap: 8,
  },
  trackDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: '#4ade80',
  },
  trackText: { color: '#fff', fontSize: 12, fontWeight: '600', flex: 1 },
  scroll: { flex: 1 },
  scrollContent: { padding: 16, gap: 12 },
  section: {
    backgroundColor: '#fff',
    borderRadius: 14,
    padding: 16,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.06,
    shadowRadius: 4,
    elevation: 2,
  },
  orderHeaderRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  orderTitle: { fontSize: 18, fontWeight: '800', color: '#111' },
  orderAmount: { fontSize: 20, fontWeight: '900', color: '#111' },
  statusBadge: { backgroundColor: '#fef3c7', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8, marginTop: 8, alignSelf: 'flex-start' },
  statusBadgeText: { fontSize: 12, fontWeight: '700', color: '#92400e' },
  codTag: { backgroundColor: '#fef9e7', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8, marginTop: 6, alignSelf: 'flex-start' },
  codTagText: { fontSize: 12, fontWeight: '600', color: '#b45309' },
  sectionTitle: { fontSize: 13, fontWeight: '700', color: '#888', textTransform: 'uppercase', marginBottom: 10, letterSpacing: 0.5 },
  trackBtn: {
    backgroundColor: '#0c831f',
    borderRadius: 12,
    padding: 14,
    alignItems: 'center',
  },
  trackBtnStop: { backgroundColor: '#dc2626' },
  trackBtnText: { color: '#fff', fontWeight: '800', fontSize: 15 },
  fieldLabel: { fontSize: 11, color: '#999', fontWeight: '600', marginTop: 8, marginBottom: 2 },
  fieldValue: { fontSize: 15, color: '#111', fontWeight: '500' },
  addressLine: { fontSize: 14, color: '#444', marginTop: 2 },
  itemRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 6, borderBottomWidth: 1, borderColor: '#f0f0f0' },
  itemName: { flex: 1, fontSize: 13, color: '#333' },
  itemQty: { fontSize: 13, color: '#666', marginHorizontal: 10 },
  itemPrice: { fontSize: 13, fontWeight: '700', color: '#111' },
  totalRow: { flexDirection: 'row', justifyContent: 'space-between', paddingTop: 10, marginTop: 4 },
  totalLabel: { fontSize: 14, fontWeight: '800', color: '#111' },
  totalValue: { fontSize: 16, fontWeight: '900', color: '#111' },
  payMethods: { flexDirection: 'row', gap: 10, marginBottom: 10 },
  payMethodBtn: { flex: 1, borderWidth: 2, borderColor: '#e0e0e0', borderRadius: 10, padding: 12, alignItems: 'center' },
  payMethodBtnActive: { borderColor: '#F5B800', backgroundColor: '#fef9e7' },
  payMethodText: { fontSize: 14, fontWeight: '600', color: '#666' },
  payMethodTextActive: { color: '#111' },
  upiQrContainer: { alignItems: 'center', paddingVertical: 12 },
  upiQrAmount: { fontSize: 28, fontWeight: '900', color: '#111', marginBottom: 12 },
  upiPayBtn: { backgroundColor: '#5a4fcf', borderRadius: 12, paddingVertical: 14, paddingHorizontal: 28, alignItems: 'center', minWidth: 220 },
  upiPayBtnText: { color: '#fff', fontWeight: '800', fontSize: 15 },
  upiPaidBadge: { backgroundColor: '#dcfce7', borderRadius: 10, paddingVertical: 10, paddingHorizontal: 20, marginBottom: 8 },
  upiPaidText: { color: '#166534', fontWeight: '700', fontSize: 14 },
  upiQrHint: { fontSize: 11, color: '#999', marginTop: 8 },
  input: { borderWidth: 1.5, borderColor: '#e0e0e0', borderRadius: 10, padding: 12, fontSize: 14, marginTop: 4, backgroundColor: '#fafafa' },
  textarea: { height: 80, textAlignVertical: 'top' },
  saveBtn: { backgroundColor: '#F5B800', borderRadius: 10, padding: 12, alignItems: 'center', marginTop: 12 },
  saveBtnDisabled: { opacity: 0.7 },
  saveBtnText: { fontSize: 14, fontWeight: '800', color: '#111' },
  actionsRow: { flexDirection: 'row', gap: 12 },
  deliveredBtn: { flex: 1, backgroundColor: '#0c831f', borderRadius: 12, padding: 14, alignItems: 'center' },
  deliveredBtnDisabled: { backgroundColor: '#a0a0a0' },
  deliveredBtnText: { color: '#fff', fontWeight: '800', fontSize: 14 },
  cancelBtn: { flex: 1, backgroundColor: '#fee2e2', borderRadius: 12, padding: 14, alignItems: 'center' },
  cancelBtnText: { color: '#dc2626', fontWeight: '800', fontSize: 14 },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
  modal: { backgroundColor: '#fff', borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 24, gap: 8 },
  modalTitle: { fontSize: 18, fontWeight: '800', color: '#111', marginBottom: 8 },
  cameraBtn: { backgroundColor: '#f0f0f0', borderRadius: 12, padding: 14, alignItems: 'center' },
  cameraBtnText: { fontSize: 14, fontWeight: '700', color: '#333' },
  proofImage: { width: '100%', height: 160, borderRadius: 10, marginTop: 8, resizeMode: 'cover' },
  closeModalBtn: { padding: 12, alignItems: 'center', marginTop: 4 },
  closeModalText: { color: '#999', fontSize: 14 },
  navigateBtn: {
    backgroundColor: '#1a73e8',
    borderRadius: 10,
    padding: 12,
    alignItems: 'center',
    marginTop: 10,
  },
  navigateBtnText: { color: '#fff', fontWeight: '700', fontSize: 14 },
  mapPreview: {
    width: '100%',
    height: 160,
    borderRadius: 10,
    marginTop: 10,
    backgroundColor: '#e8e8e8',
  },
  mapOverlay: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: 'rgba(0,0,0,0.55)',
    borderBottomLeftRadius: 10,
    borderBottomRightRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  mapOverlayText: { color: '#fff', fontSize: 11, fontWeight: '600' },
  mapOverlayHint: { color: 'rgba(255,255,255,0.7)', fontSize: 10, marginTop: 1 },
});
