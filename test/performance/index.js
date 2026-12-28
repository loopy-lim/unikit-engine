import React, {useEffect, useRef, useState} from 'react';
import {AppRegistry, Pressable, Text, View} from 'react-native';

const names = ['pointerdown', 'touchstart', 'pointerup', 'touchend'];
const counts = () => names.map(name => performance.eventCounts.get(name) ?? 0);
let presses = 0;
let delivered = 0;
let begin, end, sessionTask;
const coversWork = task => task.startTime <= begin && task.startTime + task.duration + 0.001 >= end;
const session = new PerformanceObserver(list => {
  for (const entry of list.getEntries()) {
    if (entry.entryType === 'event' && entry.name === 'touchend') delivered++;
    if (entry.entryType === 'longtask' && coversWork(entry)) sessionTask = entry;
  }
});
session.observe({entryTypes: ['event', 'longtask']});

function Timeline() {
  const [state, setState] = useState('Starting');
  const probe = useRef(null);
  useEffect(() => {
    const start = counts();
    const events = [];
    let observedTask;
    let closed = false;
    let retired = false;
    let pressed = 0;
    const check = (ok, label) => {
      if (!ok) {
        console.log(`Timeline invalid ${label}`);
        throw new Error('Invalid performance entry');
      }
    };
    const startObserver = (type, handle, options) => {
      check(PerformanceObserver.supportedEntryTypes.includes(type), 'support');
      const observer = new PerformanceObserver(list => {
        check(!closed && !retired, 'late callback');
        const entries = list.getEntriesByType(type);
        check(entries.length > 0 && entries.length === list.getEntries().length, 'type');
        for (const [i, entry] of entries.entries()) {
          check(Number.isFinite(entry.startTime) && entry.startTime >= 0 &&
            Number.isFinite(entry.duration) && entry.duration >= 0 &&
            (!i || entries[i - 1].startTime <= entry.startTime), 'ordering');
          handle(entry);
        }
      });
      observer.observe({type, ...options});
      return observer;
    };
    const event = startObserver('event', entry => {
      if (!names.includes(entry.name)) return;
      check(entry instanceof PerformanceEventTiming && entry.startTime <= entry.processingStart &&
        entry.processingStart <= entry.processingEnd && entry.processingEnd <= entry.startTime + entry.duration + 0.001,
        'processing');
      events.push(entry);
    }, {durationThreshold: 0});
    const slow = startObserver('longtask', entry => {
      check(entry instanceof PerformanceLongTaskTiming && entry.name === 'self' && entry.duration >= 50, 'longtask');
      if (coversWork(entry)) observedTask = entry;
    });
    const filtered = startObserver('event', () => check(false, 'threshold'), {durationThreshold: 60000});
    const mark = startObserver('mark', entry => {
      if (entry.name !== 'ready') return;
      check(events.length === 0 && delivered === presses && start.every(n => n === presses) &&
        counts().every(n => n === presses), 'idle');
      performance.clearMarks('ready');
      setState('Ready');
    });
    const observers = [event, slow, filtered, mark];
    const disconnect = () => observers.forEach(observer => observer.disconnect());
    performance.mark('ready');
    probe.current = {
      down() {
        begin = performance.now();
        const limit = Date.now() + 500;
        while (performance.now() - begin < 125 && Date.now() < limit) {}
        end = performance.now();
        check(end - begin >= 125, 'stimulus');
        console.log('Timeline workload finished');
      },
      press() {
        const n = ++pressed;
        presses++;
        setTimeout(() => {
          check(!retired && counts().every((v, i) => v - start[i] === n), 'counts');
          check(delivered === presses, 'session');
          check(sessionTask && coversWork(sessionTask), 'correlation');
          check(events.length === names.length && names.every(name => events.some(e => e.name === name)), 'events');
          if (n === 1) {
            const down = events.find(e => e.name === 'pointerdown');
            check(down.processingStart <= begin && end <= down.processingEnd, 'handler');
            check(observedTask && observedTask.startTime === sessionTask.startTime, 'observer');
            const buffered = new PerformanceObserver(() => check(false, 'drained'));
            buffered.observe({type: 'event', buffered: true, durationThreshold: 0});
            const entries = buffered.takeRecords();
            buffered.disconnect();
            check(events.every(e => entries.some(b => b.name === e.name && b.startTime === e.startTime)), 'buffer');
            disconnect();
            closed = true;
          }
          check(observers.every(o => o.takeRecords().length === 0), 'disconnect');
          setState(n === 1 ? 'Observed' : 'Disconnected');
        }, 100);
      },
    };
    return () => {
      retired = true;
      disconnect();
      probe.current = null;
    };
  }, []);
  return <View style={{flex: 1, padding: 40, backgroundColor: 'white'}}>
    <Text style={{fontSize: 28, height: 64}}>{`Timeline ${state}`}</Text>
    <Pressable onPointerDown={() => probe.current.down()} onPress={() => probe.current.press()}
        style={{backgroundColor: '#204e94', width: 280, height: 100, justifyContent: 'center'}}>
      <Text style={{fontSize: 24, textAlign: 'center', color: 'white'}}>Run task</Text>
    </Pressable>
  </View>;
}

AppRegistry.registerComponent('Timeline', () => Timeline);
