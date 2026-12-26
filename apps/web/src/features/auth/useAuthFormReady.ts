'use client';

import { useSyncExternalStore } from 'react';

const subscribe = () => () => {};
const ready = () => true;
const notReady = () => false;

export function useAuthFormReady(): boolean {
  // Keep the native form inactive until React can handle the submission.
  return useSyncExternalStore(subscribe, ready, notReady);
}
