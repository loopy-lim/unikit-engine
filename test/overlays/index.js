import React, {useState} from 'react';
import {AppRegistry, AppState, Modal, Pressable, Text, View} from 'react-native';
import ContextMenu from 'react-native-context-menu-view';

function Overlays() {
  const [focused, setFocused] = useState('none');
  const [bgHits, setBgHits] = useState(0);
  const [modalOpen, setModalOpen] = useState(false);
  const [shows, setShows] = useState(0);
  const [reqCloses, setReqCloses] = useState(0);
  const [dismisses, setDismisses] = useState(0);
  const [modalHits, setModalHits] = useState(0);
  const [action, setAction] = useState('-');
  const [cancels, setCancels] = useState(0);
  const [state, setState] = useState(AppState.currentState);
  React.useEffect(() => {
    const subscription = AppState.addEventListener('change', setState);
    return () => subscription.remove();
  }, []);

  const trackFocus = name => ({
    onFocus: () => setFocused(name),
    onBlur: () => setFocused(cur => (cur === name ? 'none' : cur)),
  });

  const handleMenuPress = ({nativeEvent}) => {
    const path = Array.isArray(nativeEvent.indexPath)
      ? nativeEvent.indexPath.join('.')
      : '';
    setAction(`${nativeEvent.index}:${path}:${nativeEvent.name}`);
  };

  return (
    <View style={{flex: 1, backgroundColor: '#ffffff'}}>
      <Text style={{position: 'absolute', left: 20, top: 12, fontSize: 16, color: '#111827'}}>
        {`App Overlays focus=${focused} bg=${bgHits} show=${shows} req=${reqCloses} dim=${dismisses} m=${modalHits} act=${action} can=${cancels} app=${state}`}
      </Text>

      <Pressable
        {...trackFocus('trigger')}
        onPress={() => setModalOpen(true)}
        style={{
          position: 'absolute',
          left: 40,
          top: 70,
          width: 180,
          height: 48,
          backgroundColor: '#2452a4',
          justifyContent: 'center',
          paddingLeft: 12,
        }}>
        <Text style={{color: '#ffffff', fontSize: 16}}>Open Modal</Text>
      </Pressable>

      <Pressable
        {...trackFocus('second')}
        onPress={() => setBgHits(n => n + 1)}
        style={{
          position: 'absolute',
          left: 260,
          top: 70,
          width: 180,
          height: 48,
          backgroundColor: '#008855',
          justifyContent: 'center',
          paddingLeft: 12,
        }}>
        <Text style={{color: '#ffffff', fontSize: 16}}>Behind Target</Text>
      </Pressable>

      <ContextMenu
        title="Item"
        actions={[
          {title: 'Rename'},
          {title: 'Locked', disabled: true},
          {title: 'Delete', destructive: true},
        ]}
        onPress={handleMenuPress}
        onCancel={() => setCancels(n => n + 1)}
        style={{position: 'absolute', left: 40, top: 170, width: 220, height: 60}}>
        <Pressable
          {...trackFocus('menu')}
          style={{
            width: 220,
            height: 60,
            backgroundColor: '#eef2ff',
            justifyContent: 'center',
            paddingLeft: 12,
          }}>
          <Text style={{color: '#111827', fontSize: 16}}>Context Target</Text>
        </Pressable>
      </ContextMenu>

      <ContextMenu actions={Array.from({length: 40}, (_, i) => ({title: `Choice ${i}`}))}
        onPress={handleMenuPress} onCancel={() => setCancels(n => n + 1)}
        style={{position: 'absolute', left: 580, top: 490, width: 180, height: 60, backgroundColor: '#eef2ff'}}>
        <Text>Long menu</Text>
      </ContextMenu>

      <ContextMenu
        title="Disabled"
        disabled
        actions={[{title: 'Blocked'}]}
        onPress={handleMenuPress}
        onCancel={() => setCancels(n => n + 1)}
        style={{position: 'absolute', left: 320, top: 170, width: 220, height: 60}}>
        <Pressable
          {...trackFocus('disabled')}
          style={{
            width: 220,
            height: 60,
            backgroundColor: '#f3f4f6',
            justifyContent: 'center',
            paddingLeft: 12,
          }}>
          <Text style={{color: '#111827', fontSize: 16}}>Disabled Menu</Text>
        </Pressable>
      </ContextMenu>

      <View
        style={{
          position: 'absolute',
          left: 40,
          top: 300,
          width: 120,
          height: 40,
          overflow: 'hidden',
        }}>
        <Modal
          visible={modalOpen}
          transparent
          animationType="none"
          onShow={() => setShows(n => n + 1)}
          onRequestClose={() => {
            setReqCloses(n => n + 1);
            setModalOpen(false);
          }}
          onDismiss={() => setDismisses(n => n + 1)}>
          <Pressable
            focusable={false}
            onPress={() => setModalOpen(false)}
            style={{
              position: 'absolute',
              left: 0,
              top: 0,
              right: 0,
              bottom: 0,
              backgroundColor: 'rgba(16, 24, 40, 0.5)',
            }}
          />
          <View
            style={{
              position: 'absolute',
              left: 200,
              top: 140,
              width: 400,
              height: 260,
              backgroundColor: '#fff7ed',
            }}>
            <Text style={{position: 'absolute', left: 20, top: 18, fontSize: 18, color: '#111827'}}>
              Modal Dialog
            </Text>
            <Pressable
              {...trackFocus('m1')}
              onPress={() => setModalHits(n => n + 1)}
              style={{
                position: 'absolute',
                left: 20,
                top: 60,
                width: 160,
                height: 48,
                backgroundColor: '#1d4ed8',
                justifyContent: 'center',
                paddingLeft: 12,
              }}>
              <Text style={{color: '#ffffff', fontSize: 16}}>Primary</Text>
            </Pressable>
            <Pressable
              {...trackFocus('m2')}
              onPress={() => setModalOpen(false)}
              style={{
                position: 'absolute',
                left: 200,
                top: 60,
                width: 160,
                height: 48,
                backgroundColor: '#b91c1c',
                justifyContent: 'center',
                paddingLeft: 12,
              }}>
              <Text style={{color: '#ffffff', fontSize: 16}}>Close</Text>
            </Pressable>
            <ContextMenu
              title="Dialog"
              actions={[
                {title: 'Inspect'},
                {title: 'Remove', destructive: true},
              ]}
              onPress={handleMenuPress}
              onCancel={() => setCancels(n => n + 1)}
              style={{
                position: 'absolute',
                left: 20,
                top: 140,
                width: 220,
                height: 48,
              }}>
              <View
                style={{
                  width: 220,
                  height: 48,
                  backgroundColor: '#fde68a',
                  justifyContent: 'center',
                  paddingLeft: 12,
                }}>
                <Text style={{color: '#111827', fontSize: 16}}>Modal Menu</Text>
              </View>
            </ContextMenu>
          </View>
        </Modal>
      </View>
    </View>
  );
}

AppRegistry.registerComponent('Overlays', () => Overlays);
