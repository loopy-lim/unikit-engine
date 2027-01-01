import React, {createContext, useContext, useEffect, useLayoutEffect, useRef, useState} from 'react';
import {Animated, Easing, StyleSheet, useWindowDimensions, View, type ModalProps} from 'react-native';
import {overlayID} from './layers';

type Props = Omit<ModalProps, 'modalRef'> & {modalRef?: React.Ref<React.ComponentRef<typeof View>>};
type CloseEntry = {handler: () => void; depth: number; seq: number};

const ModalDepth = createContext(0);
const closeStack: CloseEntry[] = [];
let nextSeq = 0;
(globalThis as typeof globalThis & {__unikitRequestModalClose?: () => boolean; __unikitAlertOpen?: () => boolean}).__unikitRequestModalClose = () => {
  if ((globalThis as typeof globalThis & {__unikitAlertOpen?: () => boolean}).__unikitAlertOpen?.()) return true;
  if (!closeStack.length) return false;
  let best = closeStack[0];
  for (let i = 1; i < closeStack.length; ++i) {
    const item = closeStack[i];
    if (item.depth > best.depth || (item.depth === best.depth && item.seq > best.seq)) best = item;
  }
  best.handler();
  return true;
};

type SurfaceProps = Props & {
  animationType: 'none' | 'slide' | 'fade';
  progress: Animated.Value;
  width: number;
  height: number;
  notifyShow: () => void;
};

function Surface({transparent, backdropColor, children, testID, presentationStyle, animationType, progress,
  width, height, onDismiss, onRequestClose, modalRef, notifyShow}: SurfaceProps) {
  const depth = useContext(ModalDepth);
  const shown = useRef(false);
  const dismiss = useRef(onDismiss);
  const requestClose = useRef(onRequestClose);
  useLayoutEffect(() => { dismiss.current = onDismiss; }, [onDismiss]);
  useLayoutEffect(() => { requestClose.current = onRequestClose; }, [onRequestClose]);
  useLayoutEffect(() => {
    const entry: CloseEntry = {
      handler: () => { requestClose.current?.({nativeEvent: null} as never); },
      depth,
      seq: ++nextSeq,
    };
    closeStack.push(entry);
    return () => {
      const idx = closeStack.lastIndexOf(entry);
      if (idx >= 0) closeStack.splice(idx, 1);
      dismiss.current?.();
    };
  }, [depth]);
  const sceneHeight = height > 0 ? height : 800;
  const motion = animationType === 'slide'
    ? {transform: [{translateY: progress.interpolate({inputRange: [0, 1], outputRange: [sceneHeight, 0]})}]}
    : animationType === 'fade' ? {opacity: progress} : null;
  const sheet = presentationStyle === 'formSheet' || presentationStyle === 'pageSheet';
  const compactSheet = sheet && width > 0 && width <= 500;
  const backdrop = transparent ? 'transparent' : backdropColor ?? (sheet ? 'rgba(0,0,0,0.4)' : 'white');
  const sheetWidth = compactSheet
    ? width
    : presentationStyle === 'formSheet'
      ? Math.min(540, Math.max(240, width - 48))
      : Math.min(720, Math.max(240, width - 48));
  const sheetHeight = compactSheet
    ? Math.max(240, height - 48)
    : presentationStyle === 'formSheet'
      ? Math.min(620, Math.max(240, height - 48))
      : Math.min(760, Math.max(240, height - 48));
  const onLayout = (event: any) => {
    if (!shown.current) {
      shown.current = true;
      if (animationType === 'none') notifyShow();
    }
  };
  return (
    <ModalDepth.Provider value={depth + 1}>
      <Animated.View
        ref={modalRef as never}
        nativeID={overlayID}
        testID={testID}
        accessibilityViewIsModal
        collapsable={false}
        onLayout={onLayout}
        style={[StyleSheet.absoluteFill, {backgroundColor: sheet ? backdrop : transparent ? 'transparent' : backdropColor ?? 'white'}, motion]}>
        {sheet ? (
          <View style={{flex: 1, alignItems: 'center', justifyContent: compactSheet ? 'flex-end' : 'center'}}>
            <View style={{
              width: sheetWidth, height: sheetHeight,
              borderTopLeftRadius: 16, borderTopRightRadius: 16,
              borderBottomLeftRadius: compactSheet ? 0 : 16,
              borderBottomRightRadius: compactSheet ? 0 : 16,
              overflow: 'hidden',
              backgroundColor: transparent ? 'transparent' : backdropColor ?? 'white',
            }}>
              {children}
            </View>
          </View>
        ) : children}
      </Animated.View>
    </ModalDepth.Provider>
  );
}

export default function Modal({visible = true, animationType: rawAnimationType = 'none', presentationStyle = 'fullScreen', ...props}: Props) {
  const animationType = rawAnimationType === 'slide' || rawAnimationType === 'fade' ? rawAnimationType : 'none';
  const [mounted, setMounted] = useState(visible);
  const progress = useRef(new Animated.Value(visible && animationType === 'none' ? 1 : 0)).current;
  const notified = useRef(false);
  const onShowRef = useRef(props.onShow);
  const {width, height} = useWindowDimensions();
  useLayoutEffect(() => { onShowRef.current = props.onShow; }, [props.onShow]);
  const notifyShow = () => {
    if (notified.current) return;
    notified.current = true;
    onShowRef.current?.({nativeEvent: null} as never);
  };
  useEffect(() => {
    if (visible) {
      if (!mounted) {
        progress.setValue(0);
        setMounted(true);
        return;
      }
      if (animationType === 'none') {
        progress.setValue(1);
        return;
      }
      if (notified.current) return;
      const anim = Animated.timing(progress, {toValue: 1, duration: 260, easing: Easing.out(Easing.cubic), useNativeDriver: false});
      anim.start(({finished}) => { if (finished) notifyShow(); });
      return () => anim.stop();
    }
    notified.current = false;
    if (!mounted) return;
    if (animationType === 'none') {
      progress.setValue(0);
      setMounted(false);
      return;
    }
    const anim = Animated.timing(progress, {toValue: 0, duration: 220, easing: Easing.in(Easing.cubic), useNativeDriver: false});
    anim.start(({finished}) => { if (finished) setMounted(false); });
    return () => anim.stop();
  }, [visible, mounted, animationType, progress]);
  if (!mounted) return null;
  return <Surface {...props} animationType={animationType} presentationStyle={presentationStyle}
    progress={progress} width={width} height={height} notifyShow={notifyShow} />;
}
