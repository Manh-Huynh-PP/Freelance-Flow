"use client";

import React, { useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Database, ShieldCheck, CheckCircle2, Lock, KeyRound, Server } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { useDashboard } from "@/contexts/dashboard-context";

interface DatabaseStatusProps {
  className?: string;
}

export function DatabaseStatusWidget({ className }: DatabaseStatusProps) {
  const { isAuthenticated, user } = useAuth();
  const dashboard = useDashboard();
  const [showConfigDialog, setShowConfigDialog] = useState(false);

  const lang = ((dashboard as any)?.appData?.appSettings?.language as 'en' | 'vi') || 'en';
  const isVi = lang === 'vi';

  return (
    <>
      <Card className={className}>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center space-x-2">
              <Database className="h-5 w-5 text-primary" />
              <CardTitle className="text-sm font-medium">
                {isVi ? 'Trạng thái Cơ sở dữ liệu' : 'Database Status'}
              </CardTitle>
            </div>
            <Badge
              variant="outline"
              className="text-orange-600 dark:text-orange-400 border-orange-500/30 bg-orange-50/50 dark:bg-orange-950/30"
            >
              <Server className="h-3.5 w-3.5 mr-1" />
              <span>Cloudflare D1</span>
            </Badge>
          </div>
          <CardDescription className="text-xs">
            {isVi
              ? 'Cơ sở dữ liệu SQLite Edge Zero-Trust mã hóa AES-256-GCM'
              : 'Zero-Trust SQLite Edge Database with AES-256-GCM'}
          </CardDescription>
        </CardHeader>

        <CardContent className="pt-0">
          <div className="space-y-3">
            {/* Connection Status */}
            <div className="flex items-center justify-between text-xs">
              <span className="text-muted-foreground">
                {isVi ? 'Kết nối:' : 'Connection:'}
              </span>
              <div className="flex items-center space-x-1.5">
                <span
                  className={`inline-block w-2 h-2 rounded-full ${
                    isAuthenticated ? 'bg-green-500 animate-pulse' : 'bg-amber-500'
                  }`}
                />
                <span className={isAuthenticated ? 'text-green-700 dark:text-green-400 font-medium' : 'text-amber-700 dark:text-amber-400 font-medium'}>
                  {isAuthenticated
                    ? isVi
                      ? 'D1 Server Proxy (Hoạt động)'
                      : 'D1 Server Proxy (Active)'
                    : isVi
                    ? 'Chưa đăng nhập'
                    : 'Unauthenticated'}
                </span>
              </div>
            </div>

            {/* Active Tenant / Session */}
            {isAuthenticated && user && (
              <div className="flex items-center justify-between text-xs">
                <span className="text-muted-foreground">
                  {isVi ? 'Tài khoản:' : 'Active User:'}
                </span>
                <span className="font-mono text-[11px] truncate max-w-[180px] text-foreground">
                  {user.email}
                </span>
              </div>
            )}

            {/* Security Features */}
            <div className="space-y-1.5">
              <span className="text-xs text-muted-foreground">
                {isVi ? 'Tính năng bảo mật:' : 'Security Architecture:'}
              </span>
              <div className="flex flex-wrap gap-1">
                {[
                  'Cloudflare D1',
                  'Zero-Trust Proxy',
                  'AES-256-GCM (v2)',
                  'HttpOnly Cookie',
                  'CSRF Guard',
                ].map((feature, idx) => (
                  <Badge key={idx} variant="secondary" className="text-[10px] px-1.5 py-0.5">
                    {feature}
                  </Badge>
                ))}
              </div>
            </div>

            {/* Configuration Info Button */}
            <Button
              variant="outline"
              size="sm"
              onClick={() => setShowConfigDialog(true)}
              className="w-full text-xs h-8 gap-1.5"
            >
              <ShieldCheck className="h-3.5 w-3.5 text-primary" />
              {isVi ? 'Xem Kiến trúc Bảo mật' : 'View Security Architecture'}
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Security Architecture Dialog */}
      <Dialog open={showConfigDialog} onOpenChange={setShowConfigDialog}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ShieldCheck className="w-5 h-5 text-primary" />
              {isVi ? 'Kiến trúc Zero-Trust Cloudflare D1' : 'Zero-Trust Cloudflare D1 Architecture'}
            </DialogTitle>
            <DialogDescription>
              {isVi
                ? 'Thông tin bảo mật và cơ chế bảo vệ dữ liệu người dùng'
                : 'Security model and client data protection overview'}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-3 text-xs text-muted-foreground">
            <div className="p-3 bg-muted/50 rounded-lg space-y-2">
              <div className="flex items-center gap-2 font-medium text-foreground">
                <Lock className="w-4 h-4 text-green-600" />
                <span>{isVi ? 'Không lưu Secret tại Trình duyệt' : 'Zero Secrets in Browser'}</span>
              </div>
              <p>
                {isVi
                  ? 'Toàn bộ thông tin xác thực Cloudflare D1 (API Token, Database ID) và khóa mã hóa AES-256-GCM được lưu trữ độc quyền trên máy chủ Vercel. Trình duyệt không chứa bất kỳ secret nào.'
                  : 'All Cloudflare D1 credentials (API Token, Database ID) and AES-256-GCM master keys reside exclusively on Vercel server-side environments. No database secrets exist in the browser bundle.'}
              </p>
            </div>

            <div className="p-3 bg-muted/50 rounded-lg space-y-2">
              <div className="flex items-center gap-2 font-medium text-foreground">
                <KeyRound className="w-4 h-4 text-blue-600" />
                <span>{isVi ? 'Mã hóa AES-256-GCM v2 Server-Side' : 'Server-Side AES-256-GCM v2'}</span>
              </div>
              <p>
                {isVi
                  ? 'Dữ liệu nhạy cảm của các bảng nghiệp vụ được mã hóa tự động bằng Web Crypto AES-256-GCM định dạng v2:iv:ct trước khi lưu vào Cloudflare D1.'
                  : 'Sensitive columns across business tables are encrypted automatically using Web Crypto AES-256-GCM format v2:iv:ct prior to writing into Cloudflare D1.'}
              </p>
            </div>

            <div className="p-3 bg-muted/50 rounded-lg space-y-2">
              <div className="flex items-center gap-2 font-medium text-foreground">
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                <span>{isVi ? 'Bảo vệ Phiên và CSRF' : 'HttpOnly Cookies & CSRF Protection'}</span>
              </div>
              <p>
                {isVi
                  ? 'Phiên làm việc sử dụng cookie HttpOnly Secure với SameSite=Lax. Mọi yêu cầu ghi dữ liệu đều được kiểm tra header Origin để chống tấn công CSRF.'
                  : 'Sessions utilize opaque 256-bit tokens in HttpOnly Secure cookies with SameSite=Lax. Mutating requests validate Origin headers against host names.'}
              </p>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}