import React from 'react';
import {getHeaderTitle, Header, HeaderBackButton} from '@react-navigation/elements';
import {NativeStackView as StackView} from 'unikit:native-stack';

type StackProps = React.ComponentProps<typeof StackView>;
type Descriptor = StackProps['descriptors'][string];

function withHeader(descriptor: Descriptor): Descriptor {
  const {options} = descriptor;
  if (options.headerShown === false || options.header != null) return descriptor;
  const {headerLeft, headerTitle} = options;
  return {
    ...descriptor,
    options: {
      ...options,
      headerLeft: undefined,
      headerRight: undefined,
      headerBackground: undefined,
      headerTitle: typeof headerTitle === 'string' ? headerTitle : undefined,
      header: ({back, route}) => (
        <Header {...options}
          title={getHeaderTitle(options, route.name)}
          back={back && {...back, title: options.headerBackTitle ?? back.title}}
          headerLeft={headerLeft && back && options.headerBackVisible === true
            ? props => <><HeaderBackButton {...props} />{headerLeft(props)}</>
            : headerLeft ?? (options.headerBackVisible === false ? () => null : undefined)}
        />
      ),
    },
  };
}

export function NativeStackView({descriptors, describe, ...props}: StackProps) {
  return <StackView {...props}
    descriptors={Object.fromEntries(Object.entries(descriptors).map(([key, value]) => [key, withHeader(value)]))}
    describe={(route, placeholder) => withHeader(describe(route, placeholder))}
  />;
}
