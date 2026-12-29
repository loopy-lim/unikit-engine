import React from 'react';
import {Pressable, View, type SwitchProps} from 'react-native';

export default function Switch({
  value = false, disabled, accessibilityState, onChange, onValueChange,
  trackColor, thumbColor, onTintColor, tintColor, thumbTintColor,
  ios_backgroundColor, style, ...props
}: SwitchProps) {
  const inactive = disabled ?? accessibilityState?.disabled ?? false;
  const backgroundColor = value
    ? trackColor?.true ?? onTintColor ?? '#34c759'
    : trackColor?.false ?? tintColor ?? ios_backgroundColor ?? '#aeaeb2';
  return (
    <Pressable
      accessibilityRole="switch"
      {...props}
      accessibilityState={{...accessibilityState, checked: value, disabled: inactive}}
      disabled={inactive}
      onPress={event => {
        const next = !value;
        onChange?.({...event, nativeEvent: {target: Number(event.nativeEvent.target ?? 0), value: next}});
        onValueChange?.(next);
      }}
      style={[{
        width: 51, height: 31, borderRadius: 16, padding: 2, backgroundColor,
        justifyContent: 'center', alignItems: value ? 'flex-end' : 'flex-start',
        opacity: inactive ? 0.5 : 1,
      }, style]}>
      <View pointerEvents="none" style={{
        width: 27, height: 27, borderRadius: 14,
        backgroundColor: thumbColor ?? thumbTintColor ?? 'white',
      }} />
    </Pressable>
  );
}
