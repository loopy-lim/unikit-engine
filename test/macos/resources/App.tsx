import {mount, signal, Text, View} from 'nsh';
import {Window} from 'nsh/desktop';
import {workload} from './work';

function App() {
  const count = signal(0);
  workload(n => count.set(n));
  return <View style={{flex: 1, backgroundColor: '#ffffff', justifyContent: 'center', alignItems: 'center'}}>
    <View style={{width: 360, flexDirection: 'row', flexWrap: 'wrap'}}>
      {Array.from({length: 100}, (_, i) => (
        <View style={{width: 32, height: 24, margin: 2, borderRadius: 4, backgroundColor: '#23486b', alignItems: 'center', justifyContent: 'center'}}>
          <Text style={{color: '#ffffff', fontSize: 14}}>{i}</Text>
        </View>
      ))}
    </View>
    <View style={{width: 360, height: 24, backgroundColor: '#e0e8ee'}}>
      <View style={{width: count() * 3, height: 24, backgroundColor: '#ffcc44'}} />
    </View>
    <Text style={{fontSize: 18, color: '#23486b'}}>{count()}</Text>
  </View>;
}
mount(() => <Window id="main" defaultSize={{width: 800, height: 600}} restoreBounds={false}>{App}</Window>);
