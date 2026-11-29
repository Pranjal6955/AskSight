import Ionicons from "@expo/vector-icons/Ionicons";
import { Tabs } from "expo-router";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Onboarding } from "@/components/Onboarding";
import { colors } from "@/theme";

export default function TabsLayout() {
  const insets = useSafeAreaInsets();

  return (
    <View style={{ flex: 1 }}>
      <Tabs
        screenOptions={{
          headerShown: false,
          tabBarActiveTintColor: colors.primary,
          tabBarInactiveTintColor: colors.muted,
          tabBarHideOnKeyboard: true,
          tabBarButton: ({
            ref: _ref,
            style,
            accessibilityState,
            ...buttonProps
          }) => (
            <Pressable
              {...buttonProps}
              accessibilityState={accessibilityState}
              style={({ pressed }) => [
                style,
                {
                  flex: 1,
                  height: 56,
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: 999,
                  overflow: "hidden",
                  backgroundColor: accessibilityState?.selected
                    ? colors.accentSoft
                    : "transparent",
                  opacity: pressed ? 0.85 : 1,
                },
              ]}
            />
          ),
          tabBarLabelStyle: {
            fontSize: 16,
            lineHeight: 20,
            fontWeight: "800",
          },
          tabBarItemStyle: {
            flex: 1,
            height: 56,
            marginHorizontal: 5,
            borderRadius: 26,
          },
          tabBarStyle: {
            position: "absolute",
            left: 16,
            right: 16,
            bottom: Math.max(insets.bottom, 10),
            height: 68,
            paddingVertical: 4,
            paddingHorizontal: 8,
            borderTopWidth: 0,
            borderRadius: 26,
            backgroundColor: colors.surface,
            shadowColor: colors.ink,
            shadowOffset: { width: 0, height: 6 },
            shadowOpacity: 0.14,
            shadowRadius: 14,
            elevation: 12,
          },
          sceneStyle: { backgroundColor: colors.canvas },
        }}
      >
        <Tabs.Screen
          name="home"
          options={{
            title: "Home",
            tabBarAccessibilityLabel: "Home",
            tabBarIcon: ({ focused }) => (
              <Ionicons
                name={focused ? "home" : "home-outline"}
                size={24}
                color={focused ? colors.primary : colors.muted}
              />
            ),
          }}
        />
        <Tabs.Screen
          name="history"
          options={{
            title: "History",
            tabBarAccessibilityLabel: "History",
            tabBarIcon: ({ focused }) => (
              <Ionicons
                name={focused ? "time" : "time-outline"}
                size={24}
                color={focused ? colors.primary : colors.muted}
              />
            ),
          }}
        />
        <Tabs.Screen
          name="reminders"
          options={{
            title: "Reminders",
            tabBarAccessibilityLabel: "Reminders",
            tabBarIcon: ({ focused }) => (
              <Ionicons
                name={focused ? "checkbox" : "checkbox-outline"}
                size={24}
                color={focused ? colors.primary : colors.muted}
              />
            ),
          }}
        />
        <Tabs.Screen
          name="account"
          options={{
            title: "Account",
            tabBarAccessibilityLabel: "Account",
            tabBarIcon: ({ focused }) => (
              <Ionicons
                name={focused ? "person" : "person-outline"}
                size={24}
                color={focused ? colors.primary : colors.muted}
              />
            ),
          }}
        />
      </Tabs>
      <Onboarding />
    </View>
  );
}
