// Menus and dialogs render into this element, which sits inside the part of
// the page the lock screen hides. Without it they would stay on top of the
// lock screen, with patient data in them (S-06).
import { createContext, useContext } from 'react';

const PortalContext = createContext<HTMLElement | null>(null);
export const PortalProvider = PortalContext.Provider;
export const usePortal = (): HTMLElement | null => useContext(PortalContext);
