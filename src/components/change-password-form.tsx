'use client';

import React, { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Loader2, Lock, Eye, EyeOff, Check, AlertCircle, ShieldCheck } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { useDashboard } from '@/contexts/dashboard-context';

interface ChangePasswordFormProps {
    language?: 'vi' | 'en';
    className?: string;
}

const DICT = {
    en: {
        title: 'Change Password',
        description: 'Update your password to keep your account secure.',
        currentPasswordLabel: 'Current Password',
        currentPasswordPlaceholder: 'Enter current password',
        newPasswordLabel: 'New Password',
        newPasswordPlaceholder: 'Enter new password (10–72 characters)',
        confirmPasswordLabel: 'Confirm New Password',
        confirmPasswordPlaceholder: 'Re-enter new password',
        policyHeader: 'Password Requirements:',
        policyLength: 'Between 10 and 72 characters (SEC-15)',
        policyMismatch: 'New passwords must match',
        policyDiff: 'Must be different from current password',
        updating: 'Updating password...',
        submit: 'Update Password',
        errRequired: 'Please enter current password, new password, and confirmation.',
        errMismatch: 'New passwords do not match.',
        errTooShort: 'Password must be at least 10 characters long.',
        errTooLong: 'Password cannot exceed 72 characters.',
        errSameAsCurrent: 'New password must be different from current password.',
        successTitle: 'Password updated',
        successDesc: 'Your password has been successfully changed.',
        failTitle: 'Update failed',
    },
    vi: {
        title: 'Đổi mật khẩu',
        description: 'Cập nhật mật khẩu để bảo vệ tài khoản an toàn.',
        currentPasswordLabel: 'Mật khẩu hiện tại',
        currentPasswordPlaceholder: 'Nhập mật khẩu hiện tại',
        newPasswordLabel: 'Mật khẩu mới',
        newPasswordPlaceholder: 'Nhập mật khẩu mới (10–72 ký tự)',
        confirmPasswordLabel: 'Xác nhận mật khẩu mới',
        confirmPasswordPlaceholder: 'Nhập lại mật khẩu mới',
        policyHeader: 'Yêu cầu mật khẩu:',
        policyLength: 'Độ dài từ 10 đến 72 ký tự (SEC-15)',
        policyMismatch: 'Mật khẩu xác nhận phải trùng khớp',
        policyDiff: 'Phải khác mật khẩu hiện tại',
        updating: 'Đang cập nhật mật khẩu...',
        submit: 'Cập nhật mật khẩu',
        errRequired: 'Vui lòng điền mật khẩu hiện tại, mật khẩu mới và xác nhận.',
        errMismatch: 'Mật khẩu xác nhận không trùng khớp.',
        errTooShort: 'Mật khẩu mới phải có ít nhất 10 ký tự.',
        errTooLong: 'Mật khẩu không được vượt quá 72 ký tự.',
        errSameAsCurrent: 'Mật khẩu mới phải khác mật khẩu hiện tại.',
        successTitle: 'Đổi mật khẩu thành công',
        successDesc: 'Mật khẩu của bạn đã được cập nhật thành công.',
        failTitle: 'Cập nhật thất bại',
    },
};

export function ChangePasswordForm({ language: propLang, className }: ChangePasswordFormProps) {
    const [currentPassword, setCurrentPassword] = useState('');
    const [newPassword, setNewPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    
    const [showCurrentPassword, setShowCurrentPassword] = useState(false);
    const [showNewPassword, setShowNewPassword] = useState(false);
    const [showConfirmPassword, setShowConfirmPassword] = useState(false);

    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const { toast } = useToast();

    // Determine language from prop, dashboard context, or default to Vietnamese
    let activeLang: 'vi' | 'en' = propLang || 'vi';
    try {
        const dashboard = useDashboard();
        if (!propLang && dashboard?.appSettings?.language) {
            activeLang = dashboard.appSettings.language === 'en' ? 'en' : 'vi';
        }
    } catch {
        // Outside DashboardProvider, fallback to activeLang
    }
    const t = DICT[activeLang] || DICT.vi;

    // Real-time policy evaluation
    const isLengthValid = newPassword.length >= 10 && newPassword.length <= 72;
    const isMatchValid = newPassword.length > 0 && confirmPassword.length > 0 && newPassword === confirmPassword;
    const isDiffValid = newPassword.length > 0 && currentPassword.length > 0 && newPassword !== currentPassword;

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setError('');

        if (!currentPassword || !newPassword || !confirmPassword) {
            setError(t.errRequired);
            return;
        }

        if (newPassword.length < 10) {
            setError(t.errTooShort);
            return;
        }

        if (newPassword.length > 72) {
            setError(t.errTooLong);
            return;
        }

        if (newPassword !== confirmPassword) {
            setError(t.errMismatch);
            return;
        }

        if (newPassword === currentPassword) {
            setError(t.errSameAsCurrent);
            return;
        }

        setLoading(true);

        try {
            const response = await fetch('/api/auth/change-password', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                credentials: 'same-origin',
                body: JSON.stringify({
                    currentPassword,
                    newPassword,
                }),
            });

            const result = await response.json().catch(() => null);

            if (!response.ok) {
                const message = result?.error || t.failTitle;
                setError(message);
                toast({
                    title: t.failTitle,
                    description: message,
                    variant: 'destructive',
                });
            } else {
                setCurrentPassword('');
                setNewPassword('');
                setConfirmPassword('');
                toast({
                    title: t.successTitle,
                    description: t.successDesc,
                });
            }
        } catch (err: any) {
            const message = err?.message || t.failTitle;
            setError(message);
            toast({
                title: t.failTitle,
                description: message,
                variant: 'destructive',
            });
        } finally {
            setLoading(false);
        }
    };

    return (
        <Card className={className}>
            <CardHeader>
                <div className="flex items-center gap-2">
                    <ShieldCheck className="w-5 h-5 text-primary" />
                    <CardTitle className="text-base font-semibold">{t.title}</CardTitle>
                </div>
                <CardDescription>{t.description}</CardDescription>
            </CardHeader>

            <CardContent className="space-y-4">
                {error && (
                    <Alert variant="destructive">
                        <AlertCircle className="h-4 w-4" />
                        <AlertDescription>{error}</AlertDescription>
                    </Alert>
                )}

                <form onSubmit={handleSubmit} className="space-y-4">
                    {/* Current Password Field */}
                    <div className="space-y-2">
                        <Label htmlFor="current-password">{t.currentPasswordLabel}</Label>
                        <div className="relative">
                            <Lock className="absolute left-3 top-1/2 transform -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                            <Input
                                id="current-password"
                                type={showCurrentPassword ? 'text' : 'password'}
                                placeholder={t.currentPasswordPlaceholder}
                                value={currentPassword}
                                onChange={(e) => setCurrentPassword(e.target.value)}
                                className="pl-10 pr-10"
                                disabled={loading}
                                required
                                autoComplete="current-password"
                            />
                            <button
                                type="button"
                                onClick={() => setShowCurrentPassword(!showCurrentPassword)}
                                className="absolute right-3 top-1/2 transform -translate-y-1/2 text-muted-foreground hover:text-foreground"
                                disabled={loading}
                                tabIndex={-1}
                                aria-label="Toggle current password visibility"
                            >
                                {showCurrentPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                            </button>
                        </div>
                    </div>

                    {/* New Password Field */}
                    <div className="space-y-2">
                        <Label htmlFor="new-password">{t.newPasswordLabel}</Label>
                        <div className="relative">
                            <Lock className="absolute left-3 top-1/2 transform -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                            <Input
                                id="new-password"
                                type={showNewPassword ? 'text' : 'password'}
                                placeholder={t.newPasswordPlaceholder}
                                value={newPassword}
                                onChange={(e) => setNewPassword(e.target.value)}
                                className="pl-10 pr-10"
                                disabled={loading}
                                required
                                minLength={10}
                                maxLength={72}
                                autoComplete="new-password"
                            />
                            <button
                                type="button"
                                onClick={() => setShowNewPassword(!showNewPassword)}
                                className="absolute right-3 top-1/2 transform -translate-y-1/2 text-muted-foreground hover:text-foreground"
                                disabled={loading}
                                tabIndex={-1}
                                aria-label="Toggle new password visibility"
                            >
                                {showNewPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                            </button>
                        </div>
                    </div>

                    {/* Confirm New Password Field */}
                    <div className="space-y-2">
                        <Label htmlFor="confirm-new-password">{t.confirmPasswordLabel}</Label>
                        <div className="relative">
                            <Lock className="absolute left-3 top-1/2 transform -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                            <Input
                                id="confirm-new-password"
                                type={showConfirmPassword ? 'text' : 'password'}
                                placeholder={t.confirmPasswordPlaceholder}
                                value={confirmPassword}
                                onChange={(e) => setConfirmPassword(e.target.value)}
                                className="pl-10 pr-10"
                                disabled={loading}
                                required
                                minLength={10}
                                maxLength={72}
                                autoComplete="new-password"
                            />
                            <button
                                type="button"
                                onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                                className="absolute right-3 top-1/2 transform -translate-y-1/2 text-muted-foreground hover:text-foreground"
                                disabled={loading}
                                tabIndex={-1}
                                aria-label="Toggle confirm password visibility"
                            >
                                {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                            </button>
                        </div>
                    </div>

                    {/* Password Policy Hints / Status */}
                    {newPassword.length > 0 && (
                        <div className="p-3 bg-muted/40 rounded-md border text-xs space-y-1.5">
                            <p className="font-medium text-muted-foreground">{t.policyHeader}</p>
                            <div className="flex items-center gap-2">
                                {isLengthValid ? (
                                    <Check className="w-3.5 h-3.5 text-green-600 dark:text-green-400" />
                                ) : (
                                    <AlertCircle className="w-3.5 h-3.5 text-amber-500" />
                                )}
                                <span className={isLengthValid ? 'text-green-600 dark:text-green-400' : 'text-muted-foreground'}>
                                    {t.policyLength} ({newPassword.length}/72)
                                </span>
                            </div>
                            {confirmPassword.length > 0 && (
                                <div className="flex items-center gap-2">
                                    {isMatchValid ? (
                                        <Check className="w-3.5 h-3.5 text-green-600 dark:text-green-400" />
                                    ) : (
                                        <AlertCircle className="w-3.5 h-3.5 text-destructive" />
                                    )}
                                    <span className={isMatchValid ? 'text-green-600 dark:text-green-400' : 'text-destructive'}>
                                        {t.policyMismatch}
                                    </span>
                                </div>
                            )}
                            {currentPassword.length > 0 && newPassword === currentPassword && (
                                <div className="flex items-center gap-2">
                                    <AlertCircle className="w-3.5 h-3.5 text-destructive" />
                                    <span className="text-destructive">{t.policyDiff}</span>
                                </div>
                            )}
                        </div>
                    )}

                    <Button
                        type="submit"
                        disabled={loading || (newPassword.length > 0 && (!isLengthValid || (confirmPassword.length > 0 && !isMatchValid)))}
                        className="w-full sm:w-auto"
                    >
                        {loading ? (
                            <>
                                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                                {t.updating}
                            </>
                        ) : (
                            t.submit
                        )}
                    </Button>
                </form>
            </CardContent>
        </Card>
    );
}
