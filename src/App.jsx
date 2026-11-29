// src/App.jsx
import React, { useState, useEffect, useRef, Suspense, lazy } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { onAuthStateChanged, signOut, deleteUser } from 'firebase/auth';
import { auth, rtdb, db } from './firebase/config';
import { ref, onValue, set, onDisconnect, serverTimestamp, remove, get, update } from "firebase/database";
import { doc, onSnapshot, updateDoc, getDoc, deleteDoc } from 'firebase/firestore';

import LandingPage from './pages/LandingPage';
import SignupPage from './pages/SignupPage';
import LoginPage from './pages/LoginPage';
import ForgotPasswordPage from './pages/ForgotPasswordPage';
import HomePage from './pages/HomePage';
import RoomListPage from './pages/RoomListPage';

import AboutPage from './pages/AboutPage';
import PrivacyPage from './pages/PrivacyPage';
import TermsPage from './pages/TermsPage';
import DisclaimerPage from './pages/DisclaimerPage';
import ContactPage from './pages/ContactPage';
import FAQPage from './pages/FAQPage';
import ResetPasswordPage from './pages/ResetPasswordPage';
import WelcomeDashboard from './pages/WelcomeDashboard';
import RoomSlugPage from './pages/RoomSlugPage';

// Lazily loaded — these are route-only, admin/coin/RJ-specific bundles that
// most sessions (guests, regular chat users) never visit. Splitting them out
// keeps the main bundle smaller without changing any behavior.
const AdminPanelPage = lazy(() => import('./pages/AdminPanelPage'));
const BanKickMutePanel = lazy(() => import('./pages/BanKickMutePanel'));
const BuyCoinsPage = lazy(() => import('./components/coins/BuyCoinsPage'));
const CoinWalletPage = lazy(() => import('./components/coins/CoinWalletPage'));
const Leaderboard = lazy(() => import('./components/coins/Leaderboard'));
const RJEarningsDashboard = lazy(() => import('./components/rj/RJEarningsDashboard'));
const RJWithdrawal = lazy(() => import('./components/rj/RJWithdrawal'));
const OwnerEmailCenter = lazy(() => import('./pages/OwnerEmailCenter'));
const VerifyEmailPage  = lazy(() => import('./pages/VerifyEmailPage'));

import ProtectedRoute from './components/ProtectedRoute';
import AuthRoute from './components/AuthRoute';
import ErrorBoundary from './components/ErrorBoundary';
import VPNBlockModal from './components/VPNBlockModal';
import LuxuryPageLoader from './components/LuxuryPageLoader';
import ClickBurstOverlay from './components/ClickBurstOverlay';

import { ToastContainer } from 'react-toastify';
import 'react-toastify/dist/ReactToastify.css';
import { checkUserVPN } from './utils/vpnDetection';
import { getStoredGuestGender, resolveEarliestCreatedAt } from './utils/roleUtils';
import { initGA, trackPageView } from './utils/analytics';
import { initVisitorTracking, updateVisitorPage, updateVisitorIdentity } from './utils/visitorTracking';
import { initializeUsernameStyles, clearAllUsernameStyles, syncAllUsersStyles } from './utils/usernamePreferences';
import { initializeGlobalMessageStyles, clearAllMessageStyles, syncAllUsersMessageStyles } from './utils/messageTextPreferences';
import { syncPublicProfile, recoverUserProfileFromPublic } from './utils/syncPublicProfile';
import BanKickModal from './components/BanKickModal';
import { WarningsProvider } from './contexts/WarningsContext'; // FIX 6
import './App.css';
import './styles/DarkMode.css';
import './styles/Themes.css';

// RouteTracker: must live inside BrowserRouter to use useLocation
function RouteTracker() {
  const location = useLocation();
  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) { firstRender.current = false; return; }
    trackPageView(location.pathname + location.search);
    updateVisitorPage(location.pathname);
  }, [location.pathname, location.search]);
  return null;
}

// Mount luxury click-burst particle effect on all pages EXCEPT HomePage (/room/*, /r/*)
function ConditionalClickBurst() {
  const location = useLocation();
  const p = location.pathname || '';
  if (p.startsWith('/room/') || p.startsWith('/r/')) {
    return null;
  }
  return <ClickBurstOverlay />;
}

function App() {
  const [user, setUser] = useState(null);
  const [userProfile, setUserProfile] = useState(null);
  const [loading, setLoading] = useState(true);
  const [vpnBlocked, setVpnBlocked] = useState(false);
  const [vpnInfo, setVpnInfo] = useState(null);
  const [vpnChecking, setVpnChecking] = useState(false);
  const [fontPreferences, setFontPreferences] = useState({
    fontSize: '8px',
    fontColor: '#333333',
    fontFamily: 'inherit',
    isBold: false,
    isItalic: false,
    isUnderline: false,
    isStrikethrough: false
  });
  const [banModalData, setBanModalData] = useState({}); // Added state for ban modal data
  const [showBanModal, setShowBanModal] = useState(false); // Added state for ban modal visibility
  const [error, setError] = useState(''); // Added state for error messages
  const healedProfileUidRef = useRef(null);
  const healingInProgressUidRef = useRef(null);

  // Initialize GA4 and visitor tracking once on mount
  useEffect(() => {
    initGA();
    const initialPage = window.location.pathname + window.location.search;
    initVisitorTracking({ page: initialPage });
    trackPageView(initialPage);

    // Safety fallback: Ensure app never hangs on loading screen if auth/network lags
    const safetyTimer = setTimeout(() => {
      setLoading(false);
    }, 1800);
    return () => clearTimeout(safetyTimer);
  }, []);

  // VPN Detection Effect
  useEffect(() => {
    const performVPNCheck = async () => {
      try {
        setVpnChecking(true);
        console.log('🔍 Starting VPN detection...');

        const vpnResult = await checkUserVPN();
        console.log('🔍 VPN check result:', vpnResult);

        setVpnInfo(vpnResult);

        if (!vpnResult.allowed) {
          console.log('❌ VPN/Proxy detected - blocking access');
          setVpnBlocked(true);
        } else {
          console.log('✅ IP clean - allowing access');
          setVpnBlocked(false);
        }
      } catch (error) {
        console.error('❌ VPN check failed:', error);
        // On error, allow access (fail-open approach)
        setVpnBlocked(false);
      } finally {
        setVpnChecking(false);
      }
    };

    // FIX H-04: Capture the stop function in a ref so the useEffect cleanup can
    // reliably call it. The previous code returned stop() inside .then() which is
    // just a Promise resolve value — it never reached useEffect's cleanup chain.
    let stopVPN = () => {};
    import('./utils/vpnDetection.js').then(({ startPeriodicVPNCheck, stopPeriodicVPNCheck }) => {
      startPeriodicVPNCheck((vpnResult) => {
        setVpnInfo(vpnResult);
        setVpnBlocked(true);
      });
      stopVPN = stopPeriodicVPNCheck;
    });

    // Perform VPN check on app start
    performVPNCheck();
    return () => stopVPN();
  }, []);

  useEffect(() => {
    // Initialize theme on app start from localStorage (will be updated when user profile loads)
    const savedTheme = localStorage.getItem('selectedTheme') || 'light';

    // Initialize font preferences on app start using utility
    const initializeFontPreferences = () => {
      // Always start with defaults — per-account styles are loaded from Firestore on login
      const defaultPrefs = {
        fontSize: '8px',
        fontColor: '#333333',
        fontFamily: 'inherit',
        isBold: false,
        isItalic: false,
        isUnderline: false,
        isStrikethrough: false
      };
      window.chatFontPreferences = defaultPrefs;
    };

    initializeFontPreferences();

    // Ultra-fast theme application — only light / dark
    const applyTheme = (theme) => {
      const themeClasses = ['theme-light', 'theme-dark', 'dark-mode'];

      // Remove all theme classes instantly
      document.documentElement.className = document.documentElement.className
        .split(' ')
        .filter(cls => !themeClasses.includes(cls))
        .join(' ');

      const isDark = theme === 'dark';
      const classesToAdd = [`theme-${isDark ? 'dark' : 'light'}`];
      if (isDark) classesToAdd.push('dark-mode');

      document.documentElement.classList.add(...classesToAdd);
      document.body.className = document.body.className
        .split(' ')
        .filter(cls => !themeClasses.includes(cls))
        .concat(classesToAdd)
        .join(' ');

      return isDark;
    };

    applyTheme('light');

    const unsubscribeAuth = onAuthStateChanged(auth, async (currentUser) => {
      if (currentUser) {
        if (currentUser.isAnonymous && sessionStorage.getItem('tt_username_lookup') === '1') {
          return;
        }
        setUser(currentUser);

        // Start global style listeners now that the user is authenticated.
        // These require auth and must never run before login.
        initializeUsernameStyles();
        initializeGlobalMessageStyles();
        // Sync all users' saved styles from the users collection (has proper Firestore permissions)
        setTimeout(() => {
          syncAllUsersStyles();
          syncAllUsersMessageStyles();
        }, 400);

        // Capture IP + run authenticated VPN check in background (never block profile load or login)
        void (async () => {
          try {
            const ipRes = await fetch('https://api.ipify.org?format=json');
            const { ip } = await ipRes.json();
            if (ip) {
              const userRef = doc(db, 'users', currentUser.uid);
              let username = null;
              try {
                const snap = await getDoc(userRef);
                username = snap.data()?.displayName || snap.data()?.username || null;
              } catch { /* non-fatal */ }

              updateDoc(userRef, {
                lastIP: ip,
                lastIPUpdate: new Date().toISOString()
              }).catch(() => {});

              try {
                const { checkUserVPN: _authVPNCheck } = await import('./utils/vpnDetection.js');
                const vpnResult = await _authVPNCheck({
                  uid:      currentUser.uid,
                  email:    currentUser.email || null,
                  username: username,
                });

                if (vpnResult && (vpnResult.city || vpnResult.country || vpnResult.lat != null)) {
                  const geoUpdate = {};
                  if (vpnResult.lat      != null) geoUpdate.lastLat      = vpnResult.lat;
                  if (vpnResult.lon      != null) geoUpdate.lastLon      = vpnResult.lon;
                  if (vpnResult.city)             geoUpdate.lastCity     = vpnResult.city;
                  if (vpnResult.country)          geoUpdate.lastCountry  = vpnResult.country;
                  if (vpnResult.region)           geoUpdate.lastRegion   = vpnResult.region;
                  if (vpnResult.timezone)         geoUpdate.lastTimezone = vpnResult.timezone;
                  if (vpnResult.isp)              geoUpdate.lastISP      = vpnResult.isp;
                  if (Object.keys(geoUpdate).length) {
                    updateDoc(userRef, geoUpdate).catch(() => {});
                  }
                }

                if (!vpnResult.allowed && !vpnResult._unavailable) {
                  console.warn('[VPN] Authenticated user on restricted connection — blocking');
                  setVpnInfo(vpnResult);
                  setVpnBlocked(true);
                }
              } catch (vpnErr) {
                console.warn('[VPN] Auth VPN check error (fail open):', vpnErr.message);
              }
            }
          } catch (e) {
            console.log('IP capture skipped:', e.message);
          }
        })();

        // Ban enforcement is handled entirely by the single profile onSnapshot
        // listener below (real-time, single source of truth). A second
        // onAuthStateChanged-driven ban check + its own polling interval used to
        // live here, duplicating the same enforcement — removed as part of the
        // Phase A ban-enforcement consolidation.

        // Listen to profile changes when user is logged in
        const userDocRef = doc(db, 'users', currentUser.uid);
        const unsubscribeProfile = onSnapshot(userDocRef, async (docSnap) => {
          if (docSnap.exists()) {
            const profile = docSnap.data();
            if (profile.isBanned) {
              console.log("🚫 BANNED USER DETECTED - single-listener lockdown (CSS-only, no polling interval)");

              const banData = {
                reason: profile.banReason || "Account suspended due to policy violations",
                bannedBy: profile.bannedBy || "System Administrator",
                bannedAt: profile.bannedAt ? profile.bannedAt.toDate().toISOString() : new Date().toISOString(),
                type: "account_banned",
                userId: currentUser.uid,
                email: currentUser.email,
                timestamp: Date.now()
              };

              // Persist so LoginPage can show the modal immediately after the forced
              // sign-out redirects there, before this listener re-attaches.
              localStorage.setItem('userBanStatus', JSON.stringify(banData));
              localStorage.setItem('isBannedUser', 'true');

              setBanModalData(banData);
              setShowBanModal(true);

              // Force sign out immediately
              signOut(auth);
              setUserProfile(null);
              setUser(null);

              // Block all browser navigation
              window.onbeforeunload = (e) => {
                e.preventDefault();
                e.returnValue = 'Account is suspended';
                return 'Account is suspended';
              };

              // Force URL to stay on the login page
              window.history.replaceState(null, null, '/login');

              // CSS-only lock — replaces the two separate setInterval-based
              // lockdown loops that used to run here and in a duplicate
              // onAuthStateChanged listener. A single <style> tag is enforced
              // natively by the browser and cannot be bypassed by DOM
              // manipulation, with zero ongoing JS/CPU cost.
              if (!document.getElementById('app-ban-lock')) {
                const banLockStyle = document.createElement('style');
                banLockStyle.id = 'app-ban-lock';
                banLockStyle.textContent = [
                  'body{overflow:hidden!important;position:fixed!important;width:100%!important;height:100%!important;top:0!important;left:0!important;user-select:none!important;pointer-events:none!important;}',
                  '.ban-kick-modal-overlay{z-index:2147483647!important;position:fixed!important;top:0!important;left:0!important;width:100vw!important;height:100vh!important;display:flex!important;visibility:visible!important;opacity:1!important;pointer-events:all!important;background-color:rgba(0,0,0,0.95)!important;}',
                ].join('');
                document.head.appendChild(banLockStyle);
              }

              return; // Exit early, don't process normal profile logic
            } else {
              // User is not (or no longer) banned — clear any stored ban state/lock
              localStorage.removeItem('userBanStatus');
              localStorage.removeItem('isBannedUser');
              const existingLock = document.getElementById('app-ban-lock');
              if (existingLock) existingLock.remove();
              // If this is an anonymous (guest) Firebase user, ensure the profile
              // always carries isGuest + role + gender so every downstream
              // component (Sidebar, SettingsSidebar, etc.) shows Purush/Stree/Navrang
              // instead of "Member".
              if (!currentUser.isAnonymous) {
                localStorage.removeItem('guestUser');
                localStorage.removeItem('isGuest');
                localStorage.removeItem('guestGender');
                localStorage.removeItem('guestSessionId');
              }
              const earliestJoinDate = !currentUser.isAnonymous
                ? resolveEarliestCreatedAt(profile.createdAt, currentUser.metadata?.creationTime)
                : null;
              const firestoreJoinDate = !currentUser.isAnonymous
                ? resolveEarliestCreatedAt(profile.createdAt, null)
                : null;
              const shouldHealCreatedAt = Boolean(
                !currentUser.isAnonymous &&
                earliestJoinDate &&
                (!firestoreJoinDate || (firestoreJoinDate.getTime() - earliestJoinDate.getTime()) > 60 * 60 * 1000)
              );
              if (shouldHealCreatedAt) {
                updateDoc(userDocRef, { createdAt: earliestJoinDate.toISOString() }).catch(() => {});
              }

              const baseResolved = currentUser.isAnonymous
                ? {
                    ...profile,
                    uid: currentUser.uid,
                    isGuest: true,
                    role: 'guest',
                    gender: profile.gender || getStoredGuestGender(),
                  }
                : {
                    ...profile,
                    uid: currentUser.uid,
                    ...(earliestJoinDate ? { createdAt: earliestJoinDate.toISOString() } : {}),
                    isGuest: false,
                  };

              let resolvedProfile = baseResolved;
              if (!currentUser.isAnonymous) {
                if (healedProfileUidRef.current !== currentUser.uid && healingInProgressUidRef.current !== currentUser.uid) {
                  healingInProgressUidRef.current = currentUser.uid;
                  try {
                    const { healedProfile } = await recoverUserProfileFromPublic(
                      currentUser.uid,
                      baseResolved,
                      currentUser,
                      { docExists: true }
                    );
                    if (healedProfile) resolvedProfile = { ...healedProfile, uid: currentUser.uid, isGuest: false };
                  } catch (healErr) {
                    console.warn('Profile recovery skipped:', healErr?.message ?? healErr);
                  } finally {
                    healedProfileUidRef.current = currentUser.uid;
                    if (healingInProgressUidRef.current === currentUser.uid) {
                      healingInProgressUidRef.current = null;
                    }
                  }
                }
                if (healedProfileUidRef.current === currentUser.uid) {
                  syncPublicProfile(currentUser.uid, resolvedProfile, { preserveExisting: true }).catch(() => {});
                }
              }

              setUserProfile(resolvedProfile);
              // Update visitor identity — map role to tracking type
              const _vRole = resolvedProfile.role || 'user';
              const _vType = _vRole === 'guest' ? 'guest' : 'registered';
              updateVisitorIdentity(currentUser.uid, _vType);
              // FIX 5: Broadcast profile to HomePage via window event (single Firestore listener)
              window._appUserProfile = resolvedProfile;
              window.dispatchEvent(new CustomEvent('_appUserProfileChanged', { detail: resolvedProfile }));

              // Apply user's saved theme from profile with optimization
              const userTheme = profile.selectedTheme || profile.settings?.selectedTheme || 'light';
              const currentTheme = localStorage.getItem('selectedTheme');

              if (userTheme !== currentTheme) {
                localStorage.setItem('selectedTheme', userTheme);
                applyTheme(userTheme);
              }

              // Load this account's message font preferences from Firestore (source of truth)
              // Never use localStorage — styles are per-account and must not bleed across sessions
              let finalPrefs = null;

              if (profile.messageFontPreferences) {
                finalPrefs = {
                  fontSize: profile.messageFontPreferences.fontSize || '8px',
                  fontColor: profile.messageFontPreferences.fontColor || '#333333',
                  fontFamily: profile.messageFontPreferences.fontFamily || 'inherit',
                  isBold: Boolean(profile.messageFontPreferences.isBold),
                  isItalic: Boolean(profile.messageFontPreferences.isItalic),
                  isUnderline: Boolean(profile.messageFontPreferences.isUnderline),
                  isStrikethrough: Boolean(profile.messageFontPreferences.isStrikethrough)
                };
              } else if (profile.fontPreferences) {
                finalPrefs = {
                  fontSize: profile.fontPreferences.fontSize || '8px',
                  fontColor: profile.fontPreferences.fontColor || '#333333',
                  fontFamily: profile.fontPreferences.fontFamily || 'inherit',
                  isBold: Boolean(profile.fontPreferences.isBold),
                  isItalic: Boolean(profile.fontPreferences.isItalic),
                  isUnderline: Boolean(profile.fontPreferences.isUnderline),
                  isStrikethrough: Boolean(profile.fontPreferences.isStrikethrough)
                };
              } else {
                finalPrefs = {
                  fontSize: '8px',
                  fontColor: '#333333',
                  fontFamily: 'inherit',
                  isBold: false,
                  isItalic: false,
                  isUnderline: false,
                  isStrikethrough: false
                };
              }

              // Set global window object — no localStorage
              window.chatFontPreferences = finalPrefs;
              console.log('✅ Font preferences loaded from Firestore for account:', currentUser.uid, finalPrefs);

              // Apply other user settings to localStorage (non-style settings only)
              if (profile.settings) {
                const styleKeys = new Set([
                  'chatFontSize','chatFontColor','chatFontFamily','chatIsBold','chatIsItalic',
                  'chatIsUnderline','chatIsStrikethrough','messageFontPreferences','fontPreferences',
                  'fontPrefsSource','fontPrefsUserId','fontPrefsLastUpdate','fontPrefsPreserved',
                  'usernameFontSize','usernameFontColor','usernameFontFamily','usernameIsBold',
                  'usernameIsItalic','usernameIsUnderline','usernameIsStrikethrough',
                  'usernameFontPreferences','allUsersUsernameStyles','allGlobalMessageStyles'
                ]);
                Object.entries(profile.settings).forEach(([key, value]) => {
                  if (!styleKeys.has(key) && value !== null && value !== undefined) {
                    try {
                      localStorage.setItem(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
                    } catch {}
                  }
                });
              }
            }
          } else if (!currentUser.isAnonymous) {
            if (healedProfileUidRef.current !== currentUser.uid && healingInProgressUidRef.current !== currentUser.uid) {
              healingInProgressUidRef.current = currentUser.uid;
              try {
                const fallbackBase = {
                  uid: currentUser.uid,
                  displayName: currentUser.displayName || currentUser.email?.split('@')[0] || 'User',
                  email: currentUser.email || '',
                  isGuest: false,
                };
                const { healedProfile } = await recoverUserProfileFromPublic(
                  currentUser.uid,
                  fallbackBase,
                  currentUser,
                  { docExists: false }
                );
                const resolvedFallback = { ...(healedProfile || fallbackBase), uid: currentUser.uid, isGuest: false };
                healedProfileUidRef.current = currentUser.uid;
                setUserProfile(resolvedFallback);
                window._appUserProfile = resolvedFallback;
                window.dispatchEvent(new CustomEvent('_appUserProfileChanged', { detail: resolvedFallback }));
              } catch (recoverErr) {
                console.warn('Missing doc profile recovery failed:', recoverErr?.message ?? recoverErr);
              } finally {
                if (healingInProgressUidRef.current === currentUser.uid) {
                  healingInProgressUidRef.current = null;
                }
              }
            }
          }
          setLoading(false);
        }, (error) => {
          if (error?.code !== 'permission-denied') {
            console.error('App profile onSnapshot error:', error);
          }
          setLoading(false);
        });

        // Setup online presence (use update so HomePage's room presence fields aren't wiped,
        // and explicitly clear stale currentRoomId whenever user is outside a room route)
        const userStatusRef = ref(rtdb, `/status/${currentUser.uid}`);
        const unsubscribeConnected = onValue(ref(rtdb, '.info/connected'), (snapshot) => {
            if (snapshot.val() === false) return;
            onDisconnect(userStatusRef).update({ state: 'offline', currentRoomId: null, last_changed: serverTimestamp() })
                .then(() => {
                    const inChatRoom = typeof window !== 'undefined' && /^\/(room|r)\//.test(window.location.pathname);
                    const onlineData = inChatRoom
                      ? { state: 'online', last_changed: serverTimestamp() }
                      : { state: 'online', currentRoomId: null, last_changed: serverTimestamp() };
                    return update(userStatusRef, onlineData);
                })
                .catch(() => {});
        });

        // Store unsubscribe functions globally for cleanup
        window.cleanupFirestoreListeners = () => {
          try {
            unsubscribeProfile();
            console.log('Firestore listeners cleaned up');
          } catch (error) {
            console.log('Error cleaning up listeners:', error);
          }
        };

        return () => {
          try {
            unsubscribeProfile();
            if (unsubscribeConnected) unsubscribeConnected();
            if (window.cleanupFirestoreListeners) {
              delete window.cleanupFirestoreListeners;
            }
            const existingLock = document.getElementById('app-ban-lock');
            if (existingLock) existingLock.remove();
          } catch (error) {
            console.log('Error during listener cleanup:', error);
          }
        };
      } else {
        // Only clear guest data if there is truly no active guest session.
        // Do NOT wipe it here when Firebase fires null briefly during anonymous-auth
        // restore on page reload — the anonymous session will re-resolve moments later.
        const hasActiveGuestSession = localStorage.getItem('isGuest') === 'true'
          && localStorage.getItem('guestUser') !== null;
        if (!hasActiveGuestSession) {
          localStorage.removeItem('guestUser');
          localStorage.removeItem('isGuest');
          // NOTE: Do NOT remove guestGender here — it may be set synchronously
          // at the start of a new guest login before signInAnonymously resolves.
          // guestGender is only cleared by explicit logout handlers.
        }

        // On logout/account-switch: clear ALL style data so the next account starts clean
        // Styles are per-account; they must never bleed across sessions or devices
        clearAllUsernameStyles();
        clearAllMessageStyles();
        window.chatFontPreferences = { fontSize: '8px', fontColor: '#333333', fontFamily: 'inherit', isBold: false, isItalic: false, isUnderline: false, isStrikethrough: false };
        // Clear all style-related localStorage keys
        [
          'usernameFontPreferences','messageFontPreferences','fontPreferences',
          'allUsersUsernameStyles','allGlobalUsernameStyles','allGlobalMessageStyles',
          'chatFontSize','chatFontColor','chatFontFamily','chatIsBold','chatIsItalic',
          'chatIsUnderline','chatIsStrikethrough','fontPrefsSource','fontPrefsUserId',
          'fontPrefsLastUpdate','fontPrefsPreserved','usernameFontSize','usernameFontColor',
          'usernameFontFamily','usernameIsBold','usernameIsItalic','usernameIsUnderline',
          'usernameIsStrikethrough','usernameGradientEnabled','usernameGradientStart',
          'usernameGradientEnd','usernameGradientDirection','usernameTextShadow',
          'usernameLetterSpacing','usernameAnimationEnabled','usernameAnimationType',
          'usernameAnimationDuration','usernameOutlineEnabled','usernameOutlineColor','usernameOutlineSize'
        ].forEach(key => localStorage.removeItem(key));
        console.log('✅ All style data cleared on logout — next account will load its own styles');

        healedProfileUidRef.current = null;
        healingInProgressUidRef.current = null;
        window._appUserProfile = null;
        setUser(null);
        setUserProfile(null);
        setLoading(false);
      }
    });

    return () => {
      unsubscribeAuth(); // Cleanup auth listener
      if (window.cleanupFirestoreListeners) {
        window.cleanupFirestoreListeners();
      }
      const existingLock = document.getElementById('app-ban-lock');
      if (existingLock) existingLock.remove();
    };
  }, []);


  useEffect(() => {
    const storedTheme = localStorage.getItem('selectedTheme') || 'light';

    // Remove all theme classes
    document.body.classList.remove('theme-light', 'theme-dark', 'dark-mode');
    document.documentElement.classList.remove('theme-light', 'theme-dark', 'dark-mode');

    // Only light/dark supported
    const resolvedTheme = storedTheme === 'dark' ? 'dark' : 'light';
    document.body.classList.add(`theme-${resolvedTheme}`);
    document.documentElement.classList.add(`theme-${resolvedTheme}`);

    const isDarkTheme = resolvedTheme === 'dark';
    if (isDarkTheme) {
      document.body.classList.add('dark-mode');
      document.documentElement.classList.add('dark-mode');
    }

    // Add global error handler for uncaught Firestore errors
    const handleGlobalError = (event) => {
      const error = event.error || event.reason;
      if (error?.message?.includes('FIRESTORE') && error?.message?.includes('INTERNAL ASSERTION FAILED')) {
        console.log('Global Firestore error detected, reloading page...');
        event.preventDefault();
        setTimeout(() => {
          window.location.reload();
        }, 1000);
      }
    };

    window.addEventListener('error', handleGlobalError);
    window.addEventListener('unhandledrejection', handleGlobalError);

    return () => {
      window.removeEventListener('error', handleGlobalError);
      window.removeEventListener('unhandledrejection', handleGlobalError);
    };
  }, []);

  // Guest user authentication helper
  // FIX M-01: Changed dependency from [user] to [] — run only once on mount.
  // The [user] dependency caused this effect to re-run on every auth state change.
  // Since localStorage doesn't change mid-session, a single read on mount is correct.
  useEffect(() => {
    if (auth.currentUser && !auth.currentUser.isAnonymous) {
      localStorage.removeItem('guestUser');
      localStorage.removeItem('isGuest');
      localStorage.removeItem('guestGender');
      localStorage.removeItem('guestSessionId');
      return;
    }
    const isGuest = localStorage.getItem('isGuest') === 'true';
    const guestData = localStorage.getItem('guestUser');

    if (isGuest && guestData) {
      try {
        const parsedGuestData = JSON.parse(guestData);
        if (!parsedGuestData?.uid) return; // guard against corrupt guest data
        setUser(prev => {
          if (auth.currentUser && !auth.currentUser.isAnonymous) return prev;
          if (prev && !prev.isAnonymous && !prev.isGuest) return prev;
          return {
            isGuest: true,
            uid: parsedGuestData.uid,
            displayName: parsedGuestData.displayName,
            ...parsedGuestData
          };
        });
        console.log('✅ Guest user authenticated from localStorage:', parsedGuestData.displayName);
      } catch (error) {
        console.error('❌ Error parsing guest data:', error);
        localStorage.removeItem('guestUser');
        localStorage.removeItem('isGuest');
        localStorage.removeItem('guestGender');
      }
    }
  }, []);

  // 5-minute inactivity auto-logout for guest users
  useEffect(() => {
    const INACTIVITY_LIMIT = 5 * 60 * 1000; // 5 minutes
    let inactivityTimer = null;

    const cleanupGuestAndLogout = async () => {
      const isGuest = localStorage.getItem('isGuest') === 'true';
      if (!isGuest) return;
      try {
        const cu = auth.currentUser;
        if (cu?.isAnonymous) {
          const uid = cu.uid;
          try { await remove(ref(rtdb, `status/${uid}`)); } catch {}
          // Mark guest session as ended; auto-delete after 1 hour
          try {
            const endTime = new Date().toISOString();
            const deleteAt = new Date(Date.now() + 30 * 60 * 1000).toISOString(); // 30 minutes
            await updateDoc(doc(db, 'guestSessions', uid), {
              sessionEnded: endTime,
              deleteAt,
              status: 'ended'
            });
          } catch {}
          try { await deleteDoc(doc(db, 'users', uid)); } catch {}
          try { await deleteUser(cu); } catch {}
        }
        localStorage.removeItem('guestUser');
        localStorage.removeItem('isGuest');
        localStorage.removeItem('guestGender');
        setUser(null);
        setUserProfile(null);
        window.location.href = '/';
      } catch (err) {
        console.error('Guest auto-logout error:', err);
        localStorage.removeItem('guestUser');
        localStorage.removeItem('isGuest');
        localStorage.removeItem('guestGender');
        window.location.href = '/';
      }
    };

    const resetTimer = () => {
      if (localStorage.getItem('isGuest') !== 'true') return;
      clearTimeout(inactivityTimer);
      inactivityTimer = setTimeout(cleanupGuestAndLogout, INACTIVITY_LIMIT);
    };

    const activityEvents = ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll', 'click'];

    const handleActivity = () => {
      if (localStorage.getItem('isGuest') === 'true') {
        resetTimer();
      }
    };

    // Only start the timer if this is a guest session
    if (localStorage.getItem('isGuest') === 'true') {
      activityEvents.forEach(evt => window.addEventListener(evt, handleActivity, { passive: true }));
      resetTimer();
    }

    // Re-check when user state changes (guest logs in)
    const checkGuest = () => {
      if (localStorage.getItem('isGuest') === 'true') {
        activityEvents.forEach(evt => window.addEventListener(evt, handleActivity, { passive: true }));
        resetTimer();
      }
    };
    checkGuest();

    return () => {
      clearTimeout(inactivityTimer);
      activityEvents.forEach(evt => window.removeEventListener(evt, handleActivity));
    };
  }, [user]);

  // Set up global font preference functions
  useEffect(() => {
    // Set up global functions for font preferences
    window.setFontPreference = (key, value) => {
      const keyMap = {
        chatFontSize: 'fontSize',
        fontSize: 'fontSize',
        chatFontColor: 'fontColor',
        fontColor: 'fontColor',
        chatFontFamily: 'fontFamily',
        fontFamily: 'fontFamily',
        chatIsBold: 'isBold',
        isBold: 'isBold',
        chatIsItalic: 'isItalic',
        isItalic: 'isItalic',
        chatIsUnderline: 'isUnderline',
        isUnderline: 'isUnderline',
        chatIsStrikethrough: 'isStrikethrough',
        isStrikethrough: 'isStrikethrough',
      };
      const normalizedKey = keyMap[key] || key;
      const normalizedVal = normalizedKey.startsWith('is') ? Boolean(value) : value;

      const currentPrefs = window.chatFontPreferences || fontPreferences;
      const newPreferences = { ...currentPrefs, [normalizedKey]: normalizedVal };
      setFontPreferences(newPreferences);
      window.chatFontPreferences = newPreferences;

      // Save to Firebase if user is logged in
      if (auth.currentUser && !auth.currentUser.isAnonymous) {
        try {
          updateDoc(doc(db, 'users', auth.currentUser.uid), {
            fontPreferences: newPreferences
          });
        } catch (error) {
          console.error('❌ Error saving font preferences to Firebase:', error);
        }
      }
    };

    window.getFontPreferences = () => window.chatFontPreferences || fontPreferences;

    // Initialize username styling system
    const initializeUsernameSystem = async () => {
      try {
        const { applyUsernameStyles, loadAllGlobalUsernameStyles } = await import('./utils/usernamePreferences');

        // Load all users' styles first
        loadAllGlobalUsernameStyles();

        // Also load all users' message styles
        const { loadAllGlobalMessageStyles } = await import('./utils/messageTextPreferences');
        loadAllGlobalMessageStyles();

        // Apply username styles for current user if logged in
        if (user && userProfile) {
          setTimeout(() => {
            applyUsernameStyles(userProfile);
          }, 500);
        }

        console.log('✅ Username styling system initialized');
      } catch (error) {
        console.error('❌ Error initializing username system:', error);
      }
    };

    // Initialize immediately for faster loading, with shorter delay
    setTimeout(initializeUsernameSystem, 100); // Reduced from 1000ms to 100ms

    // Make styling functions globally available
    window.auth = auth;

    console.log('✅ App initialized with complete username styling system for all users');
  }, [fontPreferences, user, userProfile]);

  // Applying the font styles and settings up a mutation observer
  const applyFontStylesToMessages = (fontPrefs) => {
        if (!fontPrefs) {
            fontPrefs = window.chatFontPreferences || {
                fontSize: '8px',
                fontColor: '#333333',
                fontFamily: 'inherit',
                isBold: false,
                isItalic: false,
                isUnderline: false,
                isStrikethrough: false
            };
        }

        const messageElements = document.querySelectorAll('.message-text, .mock-message-text');
        messageElements.forEach(element => {
            element.style.fontSize = fontPrefs.fontSize;
            element.style.color = fontPrefs.fontColor;
            element.style.fontFamily = fontPrefs.fontFamily;
            element.style.fontWeight = fontPrefs.isBold ? 'bold' : 'normal';
            element.style.fontStyle = fontPrefs.isItalic ? 'italic' : 'normal';
            element.style.textDecoration = [
                fontPrefs.isUnderline ? 'underline' : '',
                fontPrefs.isStrikethrough ? 'line-through' : ''
            ].filter(Boolean).join(' ') || 'none';
        });
    };

  const handleVPNRetry = async () => {
    setVpnChecking(true);
    setVpnBlocked(false);

    try {
      console.log('🔄 Retrying VPN check...');
      const vpnResult = await checkUserVPN();
      console.log('🔄 Retry VPN result:', vpnResult);

      setVpnInfo(vpnResult);

      if (!vpnResult.allowed) {
        setVpnBlocked(true);
      }
    } catch (error) {
      console.error('❌ VPN retry failed:', error);
      // On error, allow access
      setVpnBlocked(false);
    } finally {
      setVpnChecking(false);
    }
  };

  // Show VPN checking screen
  if (vpnChecking) {
    return (
      <div style={{
        position: 'fixed', inset: 0, zIndex: 2147483646,
        display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
        background: 'radial-gradient(ellipse at 50% 0%, rgba(124,58,237,.18) 0%, transparent 70%), linear-gradient(160deg,#0a0118 0%,#0c0220 50%,#0b011c 100%)',
        gap: '16px',
      }}>
        {/* Pulsing shield */}
        <div style={{
          width: 64, height: 64, borderRadius: '50%',
          background: 'rgba(124,58,237,.15)', border: '1px solid rgba(124,58,237,.35)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          animation: 'vpn-pulse 1.8s ease-in-out infinite',
        }}>
          <svg width="30" height="30" viewBox="0 0 24 24" fill="none">
            <path d="M12 2L3 6v5c0 5.25 3.75 10.15 9 11.35C17.25 21.15 21 16.25 21 11V6L12 2z"
              stroke="#7c3aed" strokeWidth="1.6" strokeLinejoin="round" fill="rgba(124,58,237,.2)"/>
          </svg>
        </div>
        <div style={{ color: '#fff', fontWeight: 600, fontSize: 16 }}>Checking network security…</div>
        <div style={{ color: 'rgba(255,255,255,.4)', fontSize: 13 }}>Verifying your connection</div>
        <style>{`@keyframes vpn-pulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.6;transform:scale(.94)}}`}</style>
      </div>
    );
  }

  // Show VPN block modal if VPN detected
  if (vpnBlocked) {
    return <VPNBlockModal vpnInfo={vpnInfo} onRetry={handleVPNRetry} />;
  }

  if (loading) {
    return <LuxuryPageLoader message="Initializing TingleTap…" subtitle="Loading encrypted session" />;
  }

  return (
    <WarningsProvider>
    <BrowserRouter>
      <RouteTracker />
      <ConditionalClickBurst />
      <Routes>
        <Route path="/signup" element={<AuthRoute user={user}><SignupPage /></AuthRoute>} />
        <Route path="/login" element={<AuthRoute user={user}><LoginPage /></AuthRoute>} />
        <Route path="/forgot-password" element={<AuthRoute user={user}><ForgotPasswordPage /></AuthRoute>} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        <Route path="/verify-email" element={<Suspense fallback={<LuxuryPageLoader message="Verifying Account…" />}><VerifyEmailPage /></Suspense>} />
        <Route path="/owner/email-center" element={<Suspense fallback={<LuxuryPageLoader message="Loading Email Center…" />}><OwnerEmailCenter /></Suspense>} />

        {/* ✅ FIX: Pass 'profile' to all ProtectedRoutes for consistency */}
        <Route path="/rooms" element={<ProtectedRoute user={user} profile={userProfile}><RoomListPage /></ProtectedRoute>} />
        <Route path="/room/:roomId" element={<ProtectedRoute user={user} profile={userProfile}><ErrorBoundary><HomePage user={user} /></ErrorBoundary></ProtectedRoute>} />

        <Route
          path="/admin-panel"
          element={
            <ProtectedRoute user={user} profile={userProfile}>
              <Suspense fallback={<LuxuryPageLoader message="Loading High Council Console…" subtitle="Accessing privileged controls" />}>
                <AdminPanelPage />
              </Suspense>
            </ProtectedRoute>
          }
        />

        <Route
          path="/mod-panel"
          element={
            <ProtectedRoute user={user} profile={userProfile}>
              <Suspense fallback={<LuxuryPageLoader message="Loading Guardian Shield…" subtitle="Accessing moderation tools" />}>
                <BanKickMutePanel />
              </Suspense>
            </ProtectedRoute>
          }
        />

        {/* Welcome Dashboard route */}
        <Route path="/welcome" element={<ProtectedRoute user={user} profile={userProfile}><WelcomeDashboard /></ProtectedRoute>} />

        {/* Landing Page route */}
        <Route path="/landing" element={<LandingPage />} />

        {/* New routes for About, Privacy, Terms, Disclaimer, Contact, FAQ */}
        <Route path="/about" element={<AboutPage />} />
        <Route path="/privacy" element={<PrivacyPage />} />
        <Route path="/terms" element={<TermsPage />} />
        <Route path="/disclaimer" element={<DisclaimerPage />} />
        <Route path="/contact" element={<ContactPage />} />
        <Route path="/faq" element={<FAQPage />} />

        {/* Slug-based room routes — e.g. /r/indian-chat, /r/adult-chat */}
        <Route path="/r/:roomSlug" element={<ProtectedRoute user={user} profile={userProfile}><RoomSlugPage user={user} /></ProtectedRoute>} />

        {/* ── Coin & Gift System (lazy-loaded, wrapped in a single Suspense) ── */}
        <Route path="/buy-coins" element={<ProtectedRoute user={user} profile={userProfile}><Suspense fallback={<LuxuryPageLoader message="Opening Coin Vault…" subtitle="Loading secure coin packages" />}><BuyCoinsPage /></Suspense></ProtectedRoute>} />
        <Route path="/wallet" element={<ProtectedRoute user={user} profile={userProfile}><Suspense fallback={<LuxuryPageLoader message="Opening Royal Wallet…" subtitle="Fetching balances & transactions" />}><CoinWalletPage /></Suspense></ProtectedRoute>} />
        <Route path="/leaderboard" element={<ProtectedRoute user={user} profile={userProfile}><Suspense fallback={<LuxuryPageLoader message="Loading Royal Hall of Fame…" subtitle="Calculating top gifters & receivers" />}><Leaderboard /></Suspense></ProtectedRoute>} />
        <Route path="/rj-earnings" element={<ProtectedRoute user={user} profile={userProfile}><Suspense fallback={<LuxuryPageLoader message="Loading RJ Studio Earnings…" subtitle="Fetching broadcast revenue" />}><RJEarningsDashboard /></Suspense></ProtectedRoute>} />
        <Route path="/rj-withdrawal" element={<ProtectedRoute user={user} profile={userProfile}><Suspense fallback={<LuxuryPageLoader message="Loading RJ Payout Portal…" subtitle="Opening withdrawal desk" />}><RJWithdrawal /></Suspense></ProtectedRoute>} />

        {/* Default route */}
        <Route path="/" element={user
          ? <Navigate to="/welcome" replace />
          : <LandingPage />
        } />
      </Routes>


      {/* Global Premium Toast Container — persists across all routes */}
      <ToastContainer
        position="top-right"
        autoClose={3500}
        hideProgressBar={false}
        newestOnTop
        closeOnClick
        pauseOnFocusLoss
        pauseOnHover
        draggable={false}
        toastClassName="premium-toast-root"
        style={{ zIndex: 99999, top: '16px', right: '16px' }}
        limit={4}
      />

      {/* Global Ban Modal - Forceful and Unbypassable */}
      {showBanModal && (
        <BanKickModal
          isVisible={showBanModal}
          banInfo={banModalData}
          onClose={() => {
            // Prevent modal from closing for banned users
            console.log("🚫 Attempted to close ban modal - BLOCKED");
            setShowBanModal(true);
          }}
        />
      )}
    </BrowserRouter>
    </WarningsProvider>
  );
}

export default App;

// Initialize basic font system
    const initFontSystem = () => {
      try {
        // Always use defaults — account-specific styles are loaded from Firestore on login
        if (!window.chatFontPreferences) {
          window.chatFontPreferences = {
            fontSize: '8px',
            fontColor: '#333333',
            fontFamily: 'inherit',
            isBold: false,
            isItalic: false,
            isUnderline: false,
            isStrikethrough: false
          };
        }
        console.log('✅ Basic font system initialized');
      } catch (error) {
        console.error('Error initializing font system:', error);
      }
    };

    initFontSystem();