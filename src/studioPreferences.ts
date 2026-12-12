import { createContext, useContext } from 'react';

export type StudioPreferences = Pick<Storage, 'length' | 'key' | 'getItem' | 'setItem' | 'removeItem'> & {
  readonly signal?: AbortSignal;
};

const browserPreferences: StudioPreferences = {
  get length() {
    return window.localStorage.length;
  },
  key: index => window.localStorage.key(index),
  getItem: key => window.localStorage.getItem(key),
  setItem: (key, value) => window.localStorage.setItem(key, value),
  removeItem: key => window.localStorage.removeItem(key),
};

export const StudioPreferencesContext = createContext(browserPreferences);
export const useStudioPreferences = () => useContext(StudioPreferencesContext);
