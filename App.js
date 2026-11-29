import { useState, useEffect, useRef } from 'react';
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { setSignOutHandler, resetClient, saveFcmToken } from './src/api/api';

import LoginScreen from './src/screens/LoginScreen';
import OrdersScreen from './src/screens/OrdersScreen';
import OrderDetailScreen from './src/screens/OrderDetailScreen';

const Stack = createNativeStackNavigator();

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: true,
  }),
});

async function registerForPushNotifications(agentId) {
  try {
    const { status: existingStatus } = await Notifications.getPermissionsAsync();
    let finalStatus = existingStatus;
    if (existingStatus !== 'granted') {
      const { status } = await Notifications.requestPermissionsAsync();
      finalStatus = status;
    }
    if (finalStatus !== 'granted') return;

    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('ORDER_ASSIGN_CHANNEL', {
        name: 'Order Assignments',
        importance: Notifications.AndroidImportance.MAX,
        vibrationPattern: [0, 250, 250, 250],
        sound: 'default',
      });
      await Notifications.setNotificationChannelAsync('default', {
        name: 'Default',
        importance: Notifications.AndroidImportance.DEFAULT,
      });
    }

    const tokenData = await Notifications.getExpoPushTokenAsync({
      projectId: '1fb05994-02b7-4dcb-a283-7078db75e9f7',
    });
    // For FCM, get the native device token
    const { data: fcmToken } = await Notifications.getDevicePushTokenAsync();
    await saveFcmToken(agentId, fcmToken);
  } catch (_) {}
}

export default function App() {
  const [agent, setAgent] = useState(null);
  const [booting, setBooting] = useState(true);
  const navigationRef = useRef(null);
  const notifListenerRef = useRef(null);
  const responseListenerRef = useRef(null);

  useEffect(() => {
    AsyncStorage.getItem('delivery_agent').then(v => {
      if (v) {
        const parsed = JSON.parse(v);
        setAgent(parsed);
        registerForPushNotifications(parsed.id);
      }
      setBooting(false);
    });
    setSignOutHandler(() => { resetClient(); setAgent(null); });

    // Foreground notification display
    notifListenerRef.current = Notifications.addNotificationReceivedListener(() => {});

    // Tap on notification → navigate to order
    responseListenerRef.current = Notifications.addNotificationResponseReceivedListener(response => {
      const data = response.notification.request.content.data;
      const orderId = data?.orderId;
      if (orderId && navigationRef.current) {
        navigationRef.current.navigate('OrderDetail', { orderId: Number(orderId) });
      }
    });

    return () => {
      notifListenerRef.current?.remove();
      responseListenerRef.current?.remove();
    };
  }, []);

  const handleLogin = async (agentData) => {
    setAgent(agentData);
    registerForPushNotifications(agentData.id);
  };

  if (booting) return null;

  if (!agent) {
    return (
      <SafeAreaProvider>
        <StatusBar style="dark" />
        <LoginScreen onLogin={handleLogin} />
      </SafeAreaProvider>
    );
  }

  return (
    <SafeAreaProvider>
      <StatusBar style="dark" />
      <NavigationContainer ref={navigationRef}>
        <Stack.Navigator
          screenOptions={{
            headerStyle: { backgroundColor: '#F5B800' },
            headerTintColor: '#111',
            headerTitleStyle: { fontWeight: '800' },
          }}
        >
          <Stack.Screen
            name="Orders"
            options={{ headerShown: false }}
          >
            {props => <OrdersScreen {...props} onLogout={() => setAgent(null)} />}
          </Stack.Screen>
          <Stack.Screen
            name="OrderDetail"
            component={OrderDetailScreen}
            options={{ title: 'Order Details' }}
          />
        </Stack.Navigator>
      </NavigationContainer>
    </SafeAreaProvider>
  );
}
