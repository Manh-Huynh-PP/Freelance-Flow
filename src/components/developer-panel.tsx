"use client";

import React, { useState } from 'react';
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { DatabaseStatusWidget } from "./database-status-widget";
import { useToast } from "@/hooks/use-toast";
import { 
  ChevronDown, 
  ChevronUp, 
  Code2, 
  Database, 
  Server, 
  Activity,
  Settings,
  Radio
} from "lucide-react";

const NODE_ENV = process.env.NODE_ENV || 'development';

interface DeveloperPanelProps {
  className?: string;
  isConnected?: boolean;
  channels?: any[];
}

export function DeveloperPanel({ className, isConnected = true, channels = [] }: DeveloperPanelProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const { toast } = useToast();

  // Only show in development or when explicitly enabled
  const showPanel = NODE_ENV === 'development' || process.env.NEXT_PUBLIC_SHOW_DEV_PANEL === 'true';
  if (!showPanel) return null;

  const handleTestDataProxy = async () => {
    setIsTesting(true);
    try {
      const res = await fetch('/api/data', { method: 'GET', credentials: 'include' });
      const data = await res.json();
      if (res.ok) {
        const collectionsCount = Object.keys(data.data || data || {}).length;
        toast({
          title: "Zero-Trust /api/data Healthy",
          description: `HTTP ${res.status}: Successfully retrieved ${collectionsCount} collections from Cloudflare D1.`,
        });
      } else {
        toast({
          variant: "destructive",
          title: `Data Proxy Error (${res.status})`,
          description: data.error || 'Failed to query /api/data',
        });
      }
    } catch (err: any) {
      toast({
        variant: "destructive",
        title: "Data Proxy Network Error",
        description: err.message || 'Network request failed',
      });
    } finally {
      setIsTesting(false);
    }
  };

  const handleTestAuthSession = async () => {
    try {
      const res = await fetch('/api/auth/me', { method: 'GET', credentials: 'include' });
      const data = await res.json();
      if (res.ok && data?.user) {
        toast({
          title: "Session Verified",
          description: `User: ${data.user.email} (ID: ${data.user.id.slice(0, 8)}...)`,
        });
      } else {
        toast({
          variant: "destructive",
          title: "No Active Session",
          description: "HTTP 401: Sign in to establish a Cloudflare D1 session.",
        });
      }
    } catch (err: any) {
      toast({
        variant: "destructive",
        title: "Auth Check Failed",
        description: err.message,
      });
    }
  };

  return (
    <div className={`fixed bottom-4 right-4 z-50 ${className || ''}`}>
      <Collapsible open={isOpen} onOpenChange={setIsOpen}>
        <CollapsibleTrigger asChild>
          <Button 
            variant="outline" 
            size="sm"
            className="mb-2 bg-background/95 backdrop-blur shadow-sm border-primary/20"
          >
            <Code2 className="h-4 w-4 mr-2 text-primary" />
            Zero-Trust Dev Panel
            {isOpen ? <ChevronUp className="h-4 w-4 ml-2" /> : <ChevronDown className="h-4 w-4 ml-2" />}
          </Button>
        </CollapsibleTrigger>
        
        <CollapsibleContent>
          <Card className="w-84 bg-background/95 backdrop-blur shadow-lg border-border">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm flex items-center">
                <Settings className="h-4 w-4 mr-2 text-primary" />
                Zero-Trust Dev Environment
              </CardTitle>
              <CardDescription className="text-xs">
                Cloudflare D1 & Server Proxy Diagnostics
              </CardDescription>
            </CardHeader>
            
            <CardContent className="space-y-4">
              {/* Environment Info */}
              <div className="space-y-2 p-2.5 bg-muted/40 rounded-lg text-xs">
                <div className="flex justify-between items-center">
                  <span className="text-muted-foreground">Environment:</span>
                  <Badge variant={NODE_ENV === 'production' ? 'destructive' : 'secondary'}>
                    {NODE_ENV}
                  </Badge>
                </div>
                
                <div className="flex justify-between items-center">
                  <span className="text-muted-foreground">Database:</span>
                  <Badge variant="default" className="bg-orange-600 hover:bg-orange-700">
                    Cloudflare D1
                  </Badge>
                </div>
                
                <div className="flex justify-between items-center">
                  <span className="text-muted-foreground">Real-time Protocol:</span>
                  <div className="flex items-center space-x-1.5">
                    <Radio className="h-3 w-3 text-green-500 animate-pulse" />
                    <span className="text-green-700 dark:text-green-400 font-medium">
                      BroadcastChannel
                    </span>
                  </div>
                </div>

                <div className="flex justify-between items-center">
                  <span className="text-muted-foreground">Sync Channels:</span>
                  <Badge variant="outline" className="text-[10px]">
                    ff-data, ff-auth
                  </Badge>
                </div>
              </div>

              {/* Embedded Modernized Database Status Widget */}
              <DatabaseStatusWidget />

              {/* Quick Zero-Trust Diagnostics Actions */}
              <div className="space-y-2">
                <div className="text-xs font-medium text-muted-foreground">Zero-Trust Diagnostics:</div>
                <div className="grid grid-cols-2 gap-2">
                  <Button 
                    variant="outline" 
                    size="sm" 
                    className="text-xs h-8"
                    onClick={handleTestDataProxy}
                    disabled={isTesting}
                  >
                    <Server className="h-3 w-3 mr-1 text-primary" />
                    Ping /api/data
                  </Button>
                  
                  <Button 
                    variant="outline" 
                    size="sm" 
                    className="text-xs h-8"
                    onClick={handleTestAuthSession}
                  >
                    <Activity className="h-3 w-3 mr-1 text-green-600" />
                    Check Session
                  </Button>

                  <Button 
                    variant="outline" 
                    size="sm" 
                    className="text-xs h-8"
                    onClick={() => window.location.reload()}
                  >
                    <Server className="h-3 w-3 mr-1" />
                    Reload App
                  </Button>
                  
                  <Button 
                    variant="outline" 
                    size="sm" 
                    className="text-xs h-8"
                    onClick={() => console.clear()}
                  >
                    <Database className="h-3 w-3 mr-1" />
                    Clear Console
                  </Button>
                </div>
              </div>
            </CardContent>
          </Card>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}