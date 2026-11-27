"use client";

import { useEffect } from 'react';
import { useRealtime, RealtimeSubscription } from '@/contexts/realtime-context';

/**
 * Hook to subscribe to real-time updates for a specific table
 */
export function useRealtimeSubscription(
  table: string, 
  enabled: boolean = true,
  onUpdate?: (payload: any) => void
) {
  const { subscribeToTable, unsubscribe } = useRealtime();

  useEffect(() => {
    if (!enabled) return;

    let sub: RealtimeSubscription | null = null;

    const handleUpdate = (payload: any) => {
      console.log(`📡 [RealtimeSync] Update for ${table}:`, payload);
      onUpdate?.(payload);
    };

    // Subscribe to table changes via BroadcastChannel
    sub = subscribeToTable(table, handleUpdate);

    return () => {
      if (sub) {
        unsubscribe(sub);
      }
    };
  }, [table, enabled, subscribeToTable, unsubscribe, onUpdate]);
}

/**
 * Hook to subscribe to multiple tables at once
 */
export function useMultipleRealtimeSubscriptions(
  tables: string[],
  enabled: boolean = true,
  onUpdate?: (table: string, payload: any) => void
) {
  const { subscribeToTable, unsubscribe } = useRealtime();

  useEffect(() => {
    if (!enabled || tables.length === 0) return;

    const subscriptions: RealtimeSubscription[] = [];

    tables.forEach(table => {
      const handleUpdate = (payload: any) => {
        console.log(`📡 [RealtimeSync] Multi update for ${table}:`, payload);
        onUpdate?.(table, payload);
      };

      const sub = subscribeToTable(table, handleUpdate);
      if (sub) {
        subscriptions.push(sub);
      }
    });

    return () => {
      subscriptions.forEach(sub => {
        unsubscribe(sub);
      });
    };
  }, [tables, enabled, subscribeToTable, unsubscribe, onUpdate]);
}

/**
 * Hook specifically for task updates with custom handling
 */
export function useTaskRealtimeSync() {
  const onTaskUpdate = (payload: any) => {
    const { eventType, new: newTask, old: oldTask } = payload || {};
    
    switch (eventType) {
      case 'INSERT':
        console.log('✨ [TaskSync] New task created:', newTask);
        break;
      case 'UPDATE': 
        console.log('📝 [TaskSync] Task updated:', newTask);
        break;
      case 'DELETE':
        console.log('🗑️ [TaskSync] Task deleted:', oldTask);
        break;
      default:
        console.log('🔄 [TaskSync] Task event:', payload);
        break;
    }
  };

  useRealtimeSubscription('tasks', true, onTaskUpdate);
}

/**
 * Hook for project updates
 */
export function useProjectRealtimeSync() {
  const onProjectUpdate = (payload: any) => {
    const { eventType, new: newProject, old: oldProject } = payload || {};
    
    switch (eventType) {
      case 'INSERT':
        console.log('🎯 [ProjectSync] New project created:', newProject);
        break;
      case 'UPDATE': 
        console.log('📊 [ProjectSync] Project updated:', newProject);
        break;
      case 'DELETE':
        console.log('🗑️ [ProjectSync] Project deleted:', oldProject);
        break;
      default:
        console.log('🔄 [ProjectSync] Project event:', payload);
        break;
    }
  };

  useRealtimeSubscription('projects', true, onProjectUpdate);
}