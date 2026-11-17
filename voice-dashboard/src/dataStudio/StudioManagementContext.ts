import { createContext } from 'react';

export const StudioManagementContext = createContext<{ onGroups?: () => void; onUsers?: () => void }>({});
