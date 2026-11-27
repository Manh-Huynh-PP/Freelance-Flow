"use client";

import React, { createContext, useContext, useEffect, useState, useRef, useCallback } from 'react';
import { useQueryClient } from 'react-query';
import { useToast } from "@/hooks/use-toast";

export interface RealtimeMessage {
  type: 'DATA_CHANGED';
  table: string;
  timestamp: number;
  eventType?: 'INSERT' | 'UPDATE' | 'DELETE' | string;
  payload?: any;
}

export interface RealtimeSubscription {
  id: string;
  table: string;
  callback: (payload: any) => void;
  unsubscribe: () => void;
}

export interface RealtimeContextType {
  isConnected: boolean;
  broadcastChange: (table: string, eventType?: string, payload?: any) => void;
  subscribeToTable: (table: string, callback: (payload: any) => void) => RealtimeSubscription;
  unsubscribe: (subscription: RealtimeSubscription | any) => void;
}

const RealtimeContext = createContext<RealtimeContextType | undefined>(undefined);

export function useRealtime() {
  const context = useContext(RealtimeContext);
  if (!context) {
    throw new Error('useRealtime must be used within a RealtimeProvider');
  }
  return context;
}

/**
 * Standalone broadcast utility callable from data services or hooks
 * without requiring React context access.
 */
export function broadcastDataChange(table: string, eventType: string = 'UPDATE', payload?: any) {
  if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
    try {
      const channel = new BroadcastChannel('ff-data');
      const message: RealtimeMessage = {
        type: 'DATA_CHANGED',
        table,
        timestamp: Date.now(),
        eventType,
        payload,
      };
      channel.postMessage(message);
      channel.close();
    } catch (err) {
      console.warn('[Realtime] BroadcastChannel postMessage error:', err);
    }
  }
}

interface RealtimeProviderProps {
  children: React.ReactNode;
}

export function RealtimeProvider({ children }: RealtimeProviderProps) {
  const [isConnected, setIsConnected] = useState(false);
  const subscribersRef = useRef<RealtimeSubscription[]>([]);
  const channelRef = useRef<BroadcastChannel | null>(null);
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const broadcastChange = useCallback((table: string, eventType: string = 'UPDATE', payload?: any) => {
    broadcastDataChange(table, eventType, payload);
  }, []);

  const unsubscribe = useCallback((sub: RealtimeSubscription | any) => {
    if (!sub) return;
    const subId = typeof sub === 'string' ? sub : (sub.id || sub);
    subscribersRef.current = subscribersRef.current.filter(s => s.id !== subId && s !== sub);
  }, []);

  const subscribeToTable = useCallback((table: string, callback: (payload: any) => void): RealtimeSubscription => {
    const id = `sub_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
    const subscription: RealtimeSubscription = {
      id,
      table,
      callback,
      unsubscribe: () => unsubscribe(id),
    };

    subscribersRef.current.push(subscription);
    return subscription;
  }, [unsubscribe]);

  useEffect(() => {
    if (typeof window === 'undefined' || !('BroadcastChannel' in window)) {
      setIsConnected(false);
      return;
    }

    let channel: BroadcastChannel | null = null;
    try {
      channel = new BroadcastChannel('ff-data');
      channelRef.current = channel;
      setIsConnected(true);

      channel.onmessage = (event: MessageEvent<RealtimeMessage>) => {
        if (!event?.data || event.data.type !== 'DATA_CHANGED') return;

        const { table, eventType, payload, timestamp } = event.data;
        console.log(`🔄 [BroadcastChannel] Data changed for table ${table}:`, event.data);

        // 1. Invalidate React Query cache across all listening tabs
        queryClient.invalidateQueries(['appData']);
        if (table) {
          queryClient.invalidateQueries([table]);
        }

        // 2. Dispatch to registered subscribers for table or wildcard
        const matched = subscribersRef.current.filter(
          s => s.table === '*' || s.table === table
        );
        matched.forEach(sub => {
          try {
            sub.callback(payload ?? { table, eventType, timestamp });
          } catch (cbErr) {
            console.error('[Realtime] Subscriber callback error:', cbErr);
          }
        });

        // 3. User feedback toast for primary business entities
        if (['tasks', 'projects', 'clients'].includes(table)) {
          const singular = table.endsWith('s') ? table.slice(0, -1) : table;
          const capitalized = singular.charAt(0).toUpperCase() + singular.slice(1);
          const actionText = eventType === 'INSERT' ? 'created' : eventType === 'DELETE' ? 'deleted' : 'updated';

          toast({
            title: `${capitalized} ${actionText}`,
            description: 'Changes synced across tabs',
            duration: 2500,
          });
        }
      };
    } catch (err) {
      console.warn('[Realtime] Failed to initialize BroadcastChannel:', err);
      setIsConnected(false);
    }

    return () => {
      if (channel) {
        channel.close();
      }
      channelRef.current = null;
      setIsConnected(false);
    };
  }, [queryClient, toast]);

  const contextValue: RealtimeContextType = {
    isConnected,
    broadcastChange,
    subscribeToTable,
    unsubscribe,
  };

  return (
    <RealtimeContext.Provider value={contextValue}>
      {children}
    </RealtimeContext.Provider>
  );
}