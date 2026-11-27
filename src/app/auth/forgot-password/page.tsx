'use client';

import React from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { ArrowLeft, KeyRound, Terminal, ShieldAlert, LifeBuoy } from 'lucide-react';

export default function ForgotPasswordPage() {
    return (
        <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-background to-muted p-4">
            <Card className="w-full max-w-lg shadow-lg">
                <CardHeader className="space-y-2 text-center pb-4">
                    <div className="mx-auto w-12 h-12 bg-amber-500/10 dark:bg-amber-500/20 rounded-full flex items-center justify-center mb-1">
                        <KeyRound className="w-6 h-6 text-amber-600 dark:text-amber-400" />
                    </div>
                    <CardTitle className="text-2xl font-bold tracking-tight">Password Reset</CardTitle>
                    <CardDescription className="text-sm">
                        Đặt lại mật khẩu &bull; Administrative Reset Only
                    </CardDescription>
                </CardHeader>

                <CardContent className="space-y-4">
                    <Alert className="border-amber-500/30 bg-amber-500/5 text-foreground">
                        <ShieldAlert className="h-4 w-4 text-amber-600 dark:text-amber-400" />
                        <AlertTitle className="font-semibold text-sm">Email Reset Disabled / Đã tắt tính năng qua email</AlertTitle>
                        <AlertDescription className="text-xs text-muted-foreground mt-1 leading-relaxed">
                            For security and privacy (Zero-Trust architecture), automatic password resets via email are disabled. Password resets must be performed administratively.
                        </AlertDescription>
                    </Alert>

                    <div className="space-y-3 rounded-lg border p-4 bg-card text-card-foreground text-sm">
                        <div className="flex items-start gap-3">
                            <LifeBuoy className="w-5 h-5 text-primary mt-0.5 shrink-0" />
                            <div>
                                <h4 className="font-medium text-sm">For Users / Dành cho người dùng</h4>
                                <p className="text-xs text-muted-foreground mt-0.5 leading-relaxed">
                                    Please contact your system administrator or workspace owner to request a password reset for your account.
                                    <br />
                                    <em>Vui lòng liên hệ quản trị viên hệ thống để được hỗ trợ cấp lại mật khẩu.</em>
                                </p>
                            </div>
                        </div>

                        <div className="border-t pt-3 flex items-start gap-3">
                            <Terminal className="w-5 h-5 text-primary mt-0.5 shrink-0" />
                            <div className="w-full">
                                <h4 className="font-medium text-sm">For Administrators / Dành cho Quản trị viên</h4>
                                <p className="text-xs text-muted-foreground mt-0.5 leading-relaxed">
                                    Run the administrative password management CLI command in the application root directory:
                                </p>
                                <div className="mt-2 p-2.5 rounded bg-muted font-mono text-xs text-foreground select-all border">
                                    npm run admin:set-password
                                </div>
                                <p className="text-[11px] text-muted-foreground mt-1">
                                    This CLI securely updates bcrypt hashes in Cloudflare D1 and revokes all previous sessions.
                                </p>
                            </div>
                        </div>
                    </div>
                </CardContent>

                <CardFooter className="flex flex-col space-y-2 pt-2">
                    <Button variant="outline" className="w-full" asChild>
                        <Link href="/auth/login">
                            <ArrowLeft className="w-4 h-4 mr-2" />
                            Back to Sign In / Quay lại Đăng nhập
                        </Link>
                    </Button>
                </CardFooter>
            </Card>
        </div>
    );
}
