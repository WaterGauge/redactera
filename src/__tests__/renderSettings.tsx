import type { ComponentProps } from 'react';
import { SettingsModal } from '../components/SettingsModal';
import { useDesktopUpdates } from '../utils/useDesktopUpdates';

export function TestSettings(props: Omit<ComponentProps<typeof SettingsModal>, 'updates'>) {
  return <SettingsModal {...props} updates={useDesktopUpdates()} />;
}
