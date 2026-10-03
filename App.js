import { useState, useEffect } from 'react';
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { setSignOutHandler } from './src/api/api';

import LoginScreen from './src/screens/LoginScreen';
import OrdersScreen from './src/screens/OrdersScreen';
import OrderDetailScreen from './src/screens/OrderDetailScreen';

const Stack = createNativeStackNavigator();

export default function App() {
  const [agent, setAgent] = useState(null);
  const [booting, setBooting] = useState(true);

  useEffect(() => {
    AsyncStorage.getItem('delivery_agent').then(v => {
      if (v) setAgent(JSON.parse(v));
      setBooting(false);
    });
    setSignOutHandler(() => setAgent(null));
  }, []);

  if (booting) return null;

  if (!agent) {
    return (
      <SafeAreaProvider>
        <StatusBar style="dark" />
        <LoginScreen onLogin={setAgent} />
      </SafeAreaProvider>
    );
  }

  return (
    <SafeAreaProvider>
      <StatusBar style="dark" />
      <NavigationContainer>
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
