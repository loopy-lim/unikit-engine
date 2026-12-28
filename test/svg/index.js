import React, {useState} from 'react';
import {AppRegistry, Pressable, Text, View} from 'react-native';
import Svg, {
  Circle,
  Ellipse,
  G,
  Line,
  Path,
  Polygon,
  Polyline,
  Rect,
} from 'react-native-svg';

function SvgFixture() {
  const [step, setStep] = useState(0);

  return (
    <View style={{flex: 1, backgroundColor: '#ffffff'}}>
      <Text
        style={{
          position: 'absolute',
          left: 20,
          top: 12,
          fontSize: 22,
          color: '#111827',
        }}>
        {`A SVG step=${step}`}
      </Text>

      <Pressable
        onPress={() => setStep(n => (n + 1) % 3)}
        style={{
          position: 'absolute',
          left: 600,
          top: 12,
          width: 160,
          height: 40,
          backgroundColor: '#1f2937',
          justifyContent: 'center',
          paddingLeft: 12,
        }}>
        <Text style={{color: '#ffffff', fontSize: 16}}>Next Step</Text>
      </Pressable>

      <Svg
        width={200}
        height={100}
        viewBox="0 0 100 100"
        preserveAspectRatio="xMidYMid meet"
        style={{
          position: 'absolute',
          left: 20,
          top: 70,
          backgroundColor: '#e2e8f0',
        }}>
        <Rect x={0} y={0} width={100} height={100} fill="#dc2626" />
        <Circle cx={50} cy={50} r={25} fill="#2563eb" />
      </Svg>

      <Svg
        width={120}
        height={80}
        viewBox="0 0 100 100"
        preserveAspectRatio="xMidYMid slice"
        style={{position: 'absolute', left: 240, top: 70}}>
        <Rect x={0} y={0} width={100} height={100} fill="#059669" />
      </Svg>

      <Svg
        width={160}
        height={80}
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        style={{position: 'absolute', left: 380, top: 70}}>
        <Rect x={0} y={0} width={100} height={100} rx={20} ry={20} fill="#f59e0b" />
        <Ellipse cx={50} cy={50} rx={25} ry={25} fill="#7c3aed" />
      </Svg>

      <Svg
        width={240}
        height={160}
        viewBox="0 0 240 160"
        style={{position: 'absolute', left: 20, top: 200}}>
        <Path
          d="M10 10 H90 V90 H10 Z M30 30 H70 V70 H30 Z"
          fill="#0ea5e9"
          fillRule="evenodd"
        />
        <Polygon points="110,10 190,10 150,90" fill="#ec4899" />
        <Polyline
          points="10,120 80,120 80,150"
          fill="none"
          stroke="#16a34a"
          strokeWidth={12}
        />
        <Line
          x1={110}
          y1={130}
          x2={230}
          y2={130}
          stroke="#9333ea"
          strokeWidth={12}
          strokeDasharray={[20, 20]}
        />
      </Svg>

      <Svg
        width={280}
        height={180}
        viewBox="0 0 280 180"
        color="#0d9488"
        fill="#ea580c"
        stroke="#1d4ed8"
        strokeWidth={8}
        style={{position: 'absolute', left: 280, top: 200}}>
        <Rect x={10} y={10} width={60} height={60} />
        <G fill="currentColor" stroke="none" transform="translate(90, 10)">
          <Rect x={0} y={0} width={60} height={60} />
          <Rect x={70} y={0} width={60} height={60} color="#be123c" />
        </G>
        <G opacity={0.5} transform="translate(10, 100)" stroke="none">
          <Rect x={0} y={0} width={70} height={60} fill="#ff0000" />
          <Rect x={30} y={0} width={70} height={60} fill="#0000ff" />
        </G>
        <Rect
          x={140}
          y={100}
          width={60}
          height={60}
          fill="url(#missing)"
          stroke="none"
        />
      </Svg>

      <Svg
        width={160}
        height={160}
        viewBox="0 0 160 160"
        style={{position: 'absolute', left: 580, top: 200}}>
        {step === 0 ? (
          <G fill="#2563eb">
            <Rect x={20} y={20} width={100} height={100} />
          </G>
        ) : step === 1 ? (
          <G fill="#16a34a" transform="translate(30, 0)">
            <Rect x={20} y={20} width={100} height={100} />
          </G>
        ) : (
          <G fill="#16a34a" display="none">
            <Rect x={20} y={20} width={100} height={100} />
          </G>
        )}
      </Svg>

      <Svg
        width={120}
        height={80}
        viewBox="0 0 12 8"
        style={{position: 'absolute', left: 20, top: 400}}>
        <Rect
          x={1}
          y={1}
          width={10}
          height={6}
          fill="none"
          stroke="#111827"
          strokeWidth={2}
          vectorEffect="non-scaling-stroke"
        />
      </Svg>

      <Svg
        width={100}
        height={80}
        viewBox="0 0 100 80"
        opacity={0.5}
        style={{
          position: 'absolute',
          left: 180,
          top: 400,
          transform: [{translateX: 40}],
        }}>
        <Rect x={0} y={0} width={100} height={80} fill="#ff0000" />
      </Svg>
    </View>
  );
}

AppRegistry.registerComponent('SvgFixture', () => SvgFixture);
