import React, {useEffect, useRef, useState} from 'react';
import {AppRegistry, Pressable, Text, TurboModuleRegistry, View} from 'react-native';

const body = 'A <b>한</b> & B';
const valid = data => data?.token === 'noticePrivate7' && data.item?.[0] === 31 && data.item[1]?.seen === false;
const bits = value => [value.alert, value.badge, value.sound].map(x => x === true ? 1 : x === false ? 0 : '?').join('');

function Notices() {
  const [status, setStatus] = useState('ready');
  const [opens, setOpens] = useState(0);
  const manager = useRef(null);
  const subscription = useRef(false);
  function report(message) {
    console.log(`Notice state ${message}`);
    setStatus(message);
  }
  function received(n) {
    if (n.getAlert() !== body || n.getMessage() !== body || n.getCategory() !== 'demo' || !valid(n.getData())) {
      report('bad-data');
      return;
    }
    setOpens(value => value + 1);
    report('opened');
  }
  function unsubscribe() {
    if (subscription.current) manager.current.removeEventListener('localNotification');
    subscription.current = false;
  }
  useEffect(() => unsubscribe, []);
  async function run(name) {
    try {
      if (!manager.current) {
        process.env.FB_ALLOW_NOTIFICATIONS = '1';
        manager.current = require('react-native').PushNotificationIOS;
      }
      const api = manager.current;
      const send = alertTitle => {
        const userInfo = {token: 'noticePrivate7', item: [31, {seen: false}]};
        api.presentLocalNotification({alertTitle, alertBody: body, userInfo, category: 'demo', isSilent: true});
        userInfo.item[1].seen = true;
      };
      if (name === 'Permission') {
        const initial = await api.getInitialNotification();
        const masked = await api.requestPermissions({sound: true});
        const requested = await api.requestPermissions();
        api.checkPermissions(checked => api.getAuthorizationStatus(status => {
          report(`permission-${bits(masked)}-${bits(requested)}-${bits(checked)}-${status}-${initial === null}`);
        }));
      } else if (name === 'Listen') {
        unsubscribe();
        api.addEventListener('localNotification', received);
        subscription.current = true;
        report('listening');
      } else if (name === 'Unlisten') {
        unsubscribe();
        report('off');
      } else if (name === 'List' || name === 'Remove') {
        api.getDeliveredNotifications(list => {
          if (list.some(item => !valid(item.userInfo) || typeof item.identifier !== 'string' || item.alertBody !== body)) {
            report('bad-list');
          } else if (name === 'Remove' && list.length) {
            api.removeDeliveredNotifications([list[0].identifier]);
            report('removed');
          } else {
            report(`count-${list.length}`);
          }
        });
      } else if (name === 'Clear') {
        api.removeAllDeliveredNotifications();
        report('clear');
      } else if (name === 'Invalid') {
        const loop = {};
        loop.self = loop;
        let rejected = 0;
        for (const details of [{alertBody: 'x'.repeat(4097)}, {alertTitle: '한'.repeat(171)}, {alertBody: '\0'},
          {userInfo: loop}, {userInfo: {a: 'a'.repeat(8193)}}, {userInfo: {a: Array(128).fill(1)}}, {userInfo: {x: Infinity}},
          {userInfo: new Date(0)}, {userInfo: Object.create({x: 'inherited'})}, {userInfo: {['__proto__']: 1}},
          {category: 'x'.repeat(257)}, {alertBody: ''}, {alertBody: 'prefix\ud800suffix'},
          {userInfo: {['k\udc00']: 1}}, {userInfo: {token: 'ok\udc00bad'}}]) {
          try { api.presentLocalNotification({alertBody: body, ...details}); } catch { rejected++; }
        }
        try { api.scheduleLocalNotification({alertBody: body}); } catch { rejected++; }
        try { api.setApplicationIconBadgeNumber(1); } catch { rejected++; }
        api.getApplicationIconBadgeNumber(badge => api.getScheduledLocalNotifications(scheduled => {
          report(`invalid-${rejected}-${badge}-${scheduled.length}`);
        }));
      } else if (name === 'Limit') {
        for (let i = 0; i < 16; i++) send('Batch');
        try { send('Overflow'); } catch { report('limited'); return; }
        report('overflow');
      } else if (name === 'Abandon') {
        api.presentLocalNotification({alertTitle: 'Forbidden', alertBody: body,
          get userInfo() { api.abandonPermissions(); return {}; }});
        send('Forbidden');
        api.checkPermissions(result => report(`abandoned-${bits(result)}`));
      } else if (name === 'Fatal') {
        TurboModuleRegistry.getEnforcing('ExceptionsManager').reportFatalException('Synthetic notification failure', [], 1);
        send('Keep');
        api.checkPermissions(result => console.log(`Notice after fatal ${bits(result)}`));
      } else if (name === 'Cancel') {
        api.cancelAllLocalNotifications();
        api.cancelLocalNotifications({});
        report('cancelled-scheduled');
      } else {
        send(name);
        report(`sent-${name}`);
      }
    } catch {
      report('failed');
    }
  }
  return <View style={{flex: 1, backgroundColor: '#ffffff'}}>
    <Text style={{height: 60, fontSize: 24, color: '#152138'}}>{`Notices ${status}`}</Text>
    <View style={{height: 40, backgroundColor: opens === 0 ? '#cedae9' : opens === 1 ? '#168057' : '#c63748'}}>
      <Text style={{fontSize: 20, color: opens ? 'white' : '#152138'}}>{`Opened ${opens}`}</Text>
    </View>
    <View style={{flexDirection: 'row', flexWrap: 'wrap'}}>
      {['Permission', 'Listen', 'Keep', 'Open', 'List', 'Remove', 'Clear', 'Unlisten',
        'Invalid', 'Limit', 'Abandon', 'Dismiss', 'Cancel', 'Fatal'].map(name =>
        <Pressable key={name} role="button" onPress={() => run(name)} style={{width: 190, height: 76, padding: 6}}>
          <Text style={{fontSize: 18, backgroundColor: '#e5ecfb', color: '#183966', padding: 18}}>{name}</Text>
        </Pressable>)}
    </View>
  </View>;
}
AppRegistry.registerComponent('Notices', () => Notices);
