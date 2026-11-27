'use client';

import React from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { ShieldAlert, Settings, LogIn } from 'lucide-react';

export default function ResetPasswordPage() {
    return (
        <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-background to-muted p-4">
            <Card className="w-full max-w-md shadow-lg">
                <CardHeader className="space-y-2 text-center pb-4">
                    <div className="mx-auto w-12 h-12 bg-amber-500/10 dark:bg-amber-500/20 rounded-full flex items-center justify-center mb-1">
                        <ShieldAlert className="w-6 h-6 text-amber-600 dark:text-amber-400" />
                    </div>
                    <CardTitle className="text-2xl font-bold tracking-tight">Direct Reset Disabled</CardTitle>
                    <CardDescription className="text-sm">
                        Liên kết đặt lại mật khẩu không còn khả dụng
                    </CardDescription>
                </CardHeader>

                <CardContent className="space-y-4">
                    <Alert className="border-amber-500/30 bg-amber-500/5 text-foreground">
                        <AlertTitle className="font-semibold text-sm">Security Policy / Chính sách bảo mật</AlertTitle>
                        <AlertDescription className="text-xs text-muted-foreground mt-1 leading-relaxed">
                            Email-based password reset links are disabled. If you are already logged in, you can change your password anytime in Settings. If you have forgotten your password, please contact your system administrator.
                        </AlertDescription>
                    </Alert>
                </CardContent>

                <CardFooter className="flex flex-col space-y-2">
                    <Button className="w-full" asChild>
                        <Link href="/auth/login">
                            <LogIn className="w-4 h-4 mr-2" />
                            Go to Sign In / Đến trang Đăng nhập
                        </Link>
                    </Button>
                    <Button variant="outline" className="w-full" asChild>
                        <Link href="/dashboard/settings">
                            <Settings className="w-4 h-4 mr-2" />
                            Go to Settings / Vào Cài đặt
                        </Link>
                    </Button>
                </CardFooter>
            </Card>
        </div>
    );
}
