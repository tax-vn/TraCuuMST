import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import type { EffectivePermissions, MemberPermissionRecord } from '../types';
import { auth, signInWithGooglePopup, signOutFromFirebase } from '../services/firebase';
import { ensureUserProfile, resetUserProfileCache } from '../services/cloudSyncService';
import { subscribeOwnPermission } from '../services/permissionsService';
import { isPrimaryAdminEmail } from '../utils/contactMasker';

interface FirebaseAuthContextValue {
  user: User | null;
  authReady: boolean;
  signingIn: boolean;
  authError: string;
  permissions: EffectivePermissions;
  memberRecord: MemberPermissionRecord | null;
  signInWithGoogle: () => Promise<User | null>;
  signOutGoogle: () => Promise<void>;
  clearAuthError: () => void;
}

const GUEST_PERMISSIONS: EffectivePermissions = {
  isSignedIn: false,
  isPrimaryAdmin: false,
  isActiveMember: false,
  canViewEmail: false,
  canViewPhone: false,
  canExportExcel: false,
  canEditContact: false,
  loading: false,
};

const FirebaseAuthContext = createContext<FirebaseAuthContextValue | null>(null);

export const FirebaseAuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState('');
  const [memberRecord, setMemberRecord] = useState<MemberPermissionRecord | null>(null);
  const [permLoading, setPermLoading] = useState(false);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (nextUser) {
        void ensureUserProfile(nextUser).catch((err) => {
          console.error('Failed to sync user profile:', err);
        });
      }
    });
    return unsubscribe;
  }, []);

  // Lắng nghe quyền theo thời gian thực cho tài khoản con (Admin chính có toàn quyền tức thì không cần đọc Firestore)
  useEffect(() => {
    if (!user || !user.email) {
      setMemberRecord(null);
      setPermLoading(false);
      return;
    }

    if (isPrimaryAdminEmail(user.email)) {
      setMemberRecord(null);
      setPermLoading(false);
      return;
    }

    setPermLoading(true);
    const unsub = subscribeOwnPermission(
      user.email,
      (record) => {
        setMemberRecord(record);
        setPermLoading(false);
      },
      () => {
        setMemberRecord(null);
        setPermLoading(false);
      },
    );

    return () => {
      unsub();
    };
  }, [user]);

  const permissions = useMemo<EffectivePermissions>(() => {
    if (!user || !user.email) return GUEST_PERMISSIONS;

    if (isPrimaryAdminEmail(user.email)) {
      return {
        isSignedIn: true,
        isPrimaryAdmin: true,
        isActiveMember: true,
        canViewEmail: true,
        canViewPhone: true,
        canExportExcel: true,
        canEditContact: true,
        loading: false,
      };
    }

    const isActive = Boolean(memberRecord?.active);
    return {
      isSignedIn: true,
      isPrimaryAdmin: false,
      isActiveMember: isActive,
      canViewEmail: isActive && Boolean(memberRecord?.canViewEmail),
      canViewPhone: isActive && Boolean(memberRecord?.canViewPhone),
      canExportExcel: isActive && Boolean(memberRecord?.canExportExcel),
      canEditContact: isActive && Boolean(memberRecord?.canEditContact),
      loading: permLoading,
    };
  }, [memberRecord, permLoading, user]);

  const signInWithGoogle = useCallback(async (): Promise<User | null> => {
    setSigningIn(true);
    setAuthError('');
    try {
      const signedUser = await signInWithGooglePopup();
      await ensureUserProfile(signedUser);
      return signedUser;
    } catch (err) {
      const msg =
        err instanceof Error && err.message.includes('popup-closed-by-user')
          ? 'Bạn đã đóng cửa sổ đăng nhập Google.'
          : 'Không thể đăng nhập bằng Google. Vui lòng cho phép popup trình duyệt và thử lại.';
      setAuthError(msg);
      return null;
    } finally {
      setSigningIn(false);
    }
  }, []);

  const signOutGoogle = useCallback(async (): Promise<void> => {
    setAuthError('');
    setMemberRecord(null);
    resetUserProfileCache();
    await signOutFromFirebase();
  }, []);

  return (
    <FirebaseAuthContext.Provider
      value={{
        user,
        authReady,
        signingIn,
        authError,
        permissions,
        memberRecord,
        signInWithGoogle,
        signOutGoogle,
        clearAuthError: () => setAuthError(''),
      }}
    >
      {children}
    </FirebaseAuthContext.Provider>
  );
};

export function useFirebaseAuth(): FirebaseAuthContextValue {
  const ctx = useContext(FirebaseAuthContext);
  if (!ctx) {
    throw new Error('useFirebaseAuth phải được dùng bên trong FirebaseAuthProvider.');
  }
  return ctx;
}
