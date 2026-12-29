import React, {useLayoutEffect, useRef} from 'react';
import {StyleSheet, View, type ModalProps} from 'react-native';
import {overlayID} from './layers';

type Props = Omit<ModalProps, 'modalRef'> & {modalRef?: React.Ref<React.ComponentRef<typeof View>>};

function Surface({transparent, backdropColor, children, testID, onShow, onDismiss, modalRef}: Props) {
  const shown = useRef(false);
  const dismiss = useRef(onDismiss);
  useLayoutEffect(() => { dismiss.current = onDismiss; }, [onDismiss]);
  useLayoutEffect(() => () => { dismiss.current?.(); }, []);
  return (
    <View
      ref={modalRef}
      nativeID={overlayID}
      testID={testID}
      accessibilityViewIsModal
      collapsable={false}
      onLayout={event => {
        if (!shown.current) {
          shown.current = true;
          onShow?.({...event, nativeEvent: null});
        }
      }}
      style={[StyleSheet.absoluteFill, {
        backgroundColor: transparent ? 'transparent' : backdropColor ?? 'white',
      }]}>
      {children}
    </View>
  );
}

export default function Modal({visible = true, ...props}: Props) {
  return visible ? <Surface {...props} /> : null;
}
