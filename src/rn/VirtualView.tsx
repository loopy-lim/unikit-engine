import React, {useLayoutEffect, useRef, useState} from 'react';
import {findNodeHandle, View, type ViewProps, type ViewStyle} from 'react-native';

export const VirtualViewMode = Object.freeze({Visible: 0, Prerender: 1, Hidden: 2});
export const VirtualViewRenderState = Object.freeze({Unknown: 0, Rendered: 1, None: 2});
type Rect = {x: number; y: number; width: number; height: number};
type Target = React.ElementRef<typeof View>;
type Change = {mode: number; targetRect: Rect; thresholdRect: Rect};
type Props = ViewProps & {
  ref?: React.Ref<Target>;
  hiddenStyle?: (rect: Rect) => ViewStyle;
  onModeChange?: (event: Change & {target: Target; renderState: number}) => void;
};
const manager = require('unikit:fabric').getFabricUIManager();

function createVirtualView(initial: ViewStyle | null) {
  return function VirtualView({ref, hiddenStyle, onModeChange, children, style, ...props}: Props) {
    const [hidden, setHidden] = useState(initial);
    const host = useRef<Target>(null);
    React.useImperativeHandle(ref, () => host.current!, []);
    const listener = useRef<(event: Change) => void>(() => {});
    useLayoutEffect(() => {
      listener.current = event => {
        if (!host.current) return;
        const {width, height} = event.targetRect;
        setHidden(event.mode === VirtualViewMode.Hidden ? hiddenStyle?.(event.targetRect) ?? {minWidth: width, minHeight: height} : null);
        onModeChange?.({...event, target: host.current, renderState: hidden ? VirtualViewRenderState.None : VirtualViewRenderState.Rendered});
      };
    });
    useLayoutEffect(() => {
      const tag = findNodeHandle(host.current);
      if (tag == null || !manager.observeVisibility) {
        setHidden(null);
        return;
      }
      return manager.observeVisibility(tag, (event: Change) => listener.current(event));
    }, []);
    return <View {...props} ref={host} collapsable={false} style={[style, hidden]}>{hidden ? null : children}</View>;
  };
}

export default createVirtualView(null);
export const createHiddenVirtualView = (style?: ViewStyle) => createVirtualView(style ?? {});
