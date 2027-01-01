import React, {useSyncExternalStore} from 'react';
import {AppRegistry, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View} from 'react-native';
import {overlayID} from './layers';

type AlertArgs = {
  title: string;
  message?: string;
  type?: string;
  defaultValue?: string;
  keyboardType?: React.ComponentProps<typeof TextInput>['keyboardType'];
  buttons: Record<string, string>[];
  destructiveButtonKey?: string;
  preferredButtonKey?: string;
  sheet?: boolean;
  disabledButtonIndices?: number[];
  destructiveButtonIndices?: number[] | null;
};
type Dialog = {id: number; args: AlertArgs; callback: (key: string, value?: string | {login: string; password: string}) => void};
let nextID = 0;
const queue: Dialog[] = [];
const listeners = new Set<() => void>();
const current = () => queue[0];
(globalThis as typeof globalThis & {__unikitAlertOpen?: () => boolean}).__unikitAlertOpen = () => queue.length > 0;
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function alertWithArgs(args: AlertArgs, callback: Dialog['callback']) {
  if (args.type && args.type !== 'default' && !('__unikitTextInput' in globalThis)) {
    throw new Error('This host does not support Alert.prompt text input');
  }
  queue.push({id: ++nextID, args, callback});
  listeners.forEach(listener => listener());
}

function AlertHost() {
  const dialog = useSyncExternalStore(subscribe, current);
  return dialog ? <DialogView key={dialog.id} dialog={dialog} /> : null;
}

function DialogView({dialog}: {dialog: Dialog}) {
  const {args, callback} = dialog;
  const input = args.type && args.type !== 'default';
  const login = args.type === 'login-password';
  const [value, setValue] = React.useState(args.defaultValue ?? '');
  const [password, setPassword] = React.useState('');
  const buttons = args.buttons.length ? args.buttons : input ? [{'1': 'Cancel'}, {'0': 'OK'}] : [{'0': 'OK'}];
  function select(key: string) {
    if (current() !== dialog) return;
    queue.shift();
    listeners.forEach(listener => listener());
    callback(key, login ? {login: value, password} : input ? value : undefined);
  }
  return (
    <View nativeID={overlayID} collapsable={false} accessibilityViewIsModal style={[StyleSheet.absoluteFill, {
      backgroundColor: 'rgba(0,0,0,0.4)', alignItems: 'center', justifyContent: 'center',
    }]}>
      <View style={{width: 320, maxWidth: '90%', maxHeight: '90%', backgroundColor: 'white', borderRadius: 14}}>
        <ScrollView style={{flexShrink: 1}}>
          <View style={{padding: 20, gap: 8}}>
            {args.title ? <Text style={{fontSize: 17, fontWeight: '600', color: '#111', textAlign: 'center'}}>{args.title}</Text> : null}
            {args.message ? <Text style={{color: '#222', textAlign: 'center'}}>{args.message}</Text> : null}
            {input ? <TextInput autoFocus value={value} onChangeText={setValue} placeholder={login ? 'Login' : undefined}
              keyboardType={args.keyboardType} secureTextEntry={args.type === 'secure-text'} style={field} /> : null}
            {login ? <TextInput secureTextEntry value={password} onChangeText={setPassword} placeholder="Password" style={field} /> : null}
          </View>
          {buttons.map(button => {
            const [key, label] = Object.entries(button)[0];
            const disabled = args.disabledButtonIndices?.includes(Number(key));
            const destructive = args.destructiveButtonKey === key || args.destructiveButtonIndices?.includes(Number(key));
            return (
              <Pressable key={key} accessibilityRole="button" focusable={!disabled} disabled={disabled} onPress={() => select(key)}
                style={{padding: 14, borderTopWidth: 1, borderColor: '#ddd'}}>
                <Text style={{
                  textAlign: 'center', fontSize: 16,
                  fontWeight: key === args.preferredButtonKey ? '600' : '400',
                  color: disabled ? '#888' : destructive ? '#bb2020' : '#005ec4',
                }}>{label || 'OK'}</Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>
    </View>
  );
}

const field = {height: 38, paddingHorizontal: 8, borderColor: '#bbb', borderWidth: 1, borderRadius: 6, color: '#111'};

function Root({children}: React.PropsWithChildren) {
  return <>{children}<AlertHost /></>;
}

type Sheet = Pick<AlertArgs, 'message' | 'disabledButtonIndices' | 'destructiveButtonIndices'> & {title?: string; options: string[]};
type Share = {subject?: string; url?: string; message?: string};
const {nativeModuleProxy} = globalThis as typeof globalThis & {
  nativeModuleProxy: {
    AlertManager?: {alertWithArgs: typeof alertWithArgs};
    DialogManagerAndroid?: object;
    ActionSheetManager?: object;
    Clipboard?: {setString(text: string): void};
  };
};
if (nativeModuleProxy.Clipboard && !nativeModuleProxy.ActionSheetManager) {
  const clipboard = nativeModuleProxy.Clipboard;
  nativeModuleProxy.ActionSheetManager = {
    getConstants: () => ({}),
    showActionSheetWithOptions({title = '', options, ...rest}: Sheet, select: (index: number) => void) {
      const buttons = options.map((label, index) => ({[String(index)]: label}));
      alertWithArgs({...rest, sheet: true, title, buttons}, key => select(Number(key)));
    },
    showShareActionSheetWithOptions(data: Share, reject: (error: unknown) => void, complete: (ok: boolean, type?: string) => void) {
      const message = [data.message, data.url].filter(Boolean).join('\n');
      alertWithArgs({sheet: true, title: data.subject ?? 'Share', message, buttons: [{'0': 'Copy'}, {'1': 'Cancel'}]}, key => {
        if (key !== '0') return complete(false);
        try { clipboard.setString(message); } catch (error) { reject(error); return; }
        complete(true, 'com.apple.UIKit.activity.CopyToPasteboard');
      });
    },
    dismissActionSheet() {
      if (!current()?.args.sheet) return;
      queue.shift();
      listeners.forEach(listener => listener());
    },
  };
}
if (Platform.OS === 'android') {
  const resolveAssetSource = require('unikit:assets').default;
  resolveAssetSource.addCustomSourceTransformer((resolver: {scaledAssetURLNearBundle(): object}) => resolver.scaledAssetURLNearBundle());
  const constants = {buttonClicked: 'buttonClicked', dismissed: 'dismissed', buttonPositive: -1, buttonNegative: -2, buttonNeutral: -3};
  nativeModuleProxy.DialogManagerAndroid ??= {
    getConstants: () => constants,
    showAlert(config: {title?: string; message?: string; items?: string[]; buttonPositive?: string; buttonNegative?: string; buttonNeutral?: string},
      onError: (reason: string) => void, onAction: (action: string, key: number) => void) {
      const buttons = (config.items ?? []).map((label, index) => ({[String(index)]: label}));
      for (const key of ['buttonNeutral', 'buttonNegative', 'buttonPositive'] as const) {
        const label = config[key];
        if (label !== undefined) buttons.push({[String(constants[key])]: label});
      }
      if (!buttons.length) return onError('No dialog actions');
      alertWithArgs({title: config.title ?? '', message: config.message, buttons}, key => onAction(constants.buttonClicked, Number(key)));
    },
  };
}
nativeModuleProxy.AlertManager ??= {alertWithArgs};
AppRegistry.setWrapperComponentProvider(() => Root);
