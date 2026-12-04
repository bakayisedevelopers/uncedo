import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Platform, Pressable, StatusBar, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { HelperHomeCallToActionSheet } from '../../components/app/HelperHomeCallToActionSheet';
import { HelperHomeMap } from '../../components/app/HelperHomeMap';
import { useAuth } from '../../context/AuthContext';
import { useHelpersApp } from '../../context/HelpersAppContext';
import { formatCurrency } from '../../utils/payouts';
import {
  getCurrentHelperLocation,
  requestHelperMapLocationPermission,
  watchHelperLocation,
} from '../../services/nearbyCustomersMapService';

export function ProviderDashboardScreen({
  navigate,
  bottomInset = 0,
  bottomNavVisible = true,
  onBottomNavVisibilityChange,
  notifications = [],
  onOpenNotification,
}) {
  const { user } = useAuth();
  const { height: windowHeight } = useWindowDimensions();
  const { profile, onboardingStatus, restriction, actions, saveError, saving, activeJob, homeLocation, setHomeLocation, paymentSummary } = useHelpersApp();
  const [composerHeight, setComposerHeight] = useState(0);
  const [mapError, setMapError] = useState('');
  const [mapLoading, setMapLoading] = useState(true);
  const [dismissedNoticeId, setDismissedNoticeId] = useState('');
  const locationSubscriptionRef = useRef(null);
  const ctaGap = 14;

  const isRestricted = Boolean(restriction?.restricted);
  const isOnline = !isRestricted && profile.onlineStatus === 'online';
  const canGoOnline = !isRestricted && Boolean(onboardingStatus.complete || onboardingStatus.verificationDispatchReady);
  const needsProfileCompletion = !canGoOnline;
  const androidStatusBarInset = Platform.OS === 'android' ? (StatusBar.currentHeight || 0) : 0;
  const effectiveBottomInset = bottomNavVisible ? bottomInset : 0;
  const composerOffset = Math.max(0, effectiveBottomInset + ctaGap);

  const safetyNotice = useMemo(() => (
    (Array.isArray(notifications) ? notifications : []).find((item) => {
      const type = String(item?.type || '').toLowerCase();
      return type.includes('safety') || type.includes('suspension');
    }) || null
  ), [notifications]);
  const unreadSafetyNotice = safetyNotice && !safetyNotice.read && safetyNotice.id !== dismissedNoticeId
    ? safetyNotice
    : null;

  const currentUserMarker = useMemo(() => (
    homeLocation
      ? {
          ...homeLocation,
          initials: String(profile?.fullName || user?.displayName || 'You').trim(),
          profilePhoto: String(profile?.profilePhoto || profile?.selfieUrl || '').trim(),
        }
      : null
  ), [homeLocation, profile?.fullName, profile?.profilePhoto, profile?.selfieUrl, user?.displayName]);

  useEffect(() => {
    if (!user?.uid) {
      return () => {};
    }

    let active = true;

    const handleLocation = async (location) => {
      if (!active) return;
      setHomeLocation(location);
      setMapError('');
      setMapLoading(false);
    };

    const start = async () => {
      try {
        const granted = await requestHelperMapLocationPermission();
        if (!active) return;

        if (!granted) {
          setMapLoading(false);
          setMapError('Location access is required to show your position and service radius.');
          return;
        }

        const initialLocation = await getCurrentHelperLocation();
        if (initialLocation) {
          await handleLocation(initialLocation);
        } else if (active) {
          setMapLoading(false);
        }

        locationSubscriptionRef.current = await watchHelperLocation(handleLocation);
      } catch (error) {
        if (active) {
          setMapLoading(false);
          setMapError(error.message || 'Unable to start live location right now.');
        }
      }
    };

    start();

    return () => {
      active = false;
      locationSubscriptionRef.current?.remove?.();
      locationSubscriptionRef.current = null;
    };
  }, [user?.uid]);

  useEffect(() => {
    if (!onBottomNavVisibilityChange || !windowHeight || !composerHeight) {
      return;
    }

    const availableHeight = windowHeight - androidStatusBarInset;
    const shouldHideBottomNav = composerHeight >= availableHeight - 40;
    const shouldShowBottomNav = composerHeight <= availableHeight - bottomInset - 120;

    if (shouldHideBottomNav && bottomNavVisible) {
      onBottomNavVisibilityChange(false);
    } else if (shouldShowBottomNav && !bottomNavVisible) {
      onBottomNavVisibilityChange(true);
    }
  }, [
    androidStatusBarInset,
    bottomInset,
    bottomNavVisible,
    composerHeight,
    onBottomNavVisibilityChange,
    windowHeight,
  ]);

  const handlePrimaryAction = async () => {
    if (isRestricted) {
      await actions.toggleOnlineStatus();
      Alert.alert(
        restriction?.headline || 'Account restricted',
        restriction?.detail || 'You cannot go online right now.',
        [
          {
            text: 'View notices',
            onPress: () => navigate({ key: 'HelperNotifications', params: { parentTab: 'Profile' } }),
          },
          { text: 'OK', style: 'cancel' },
        ],
      );
      return;
    }

    if (!canGoOnline) {
      navigate('ProfileCompletion');
      return;
    }

    await actions.toggleOnlineStatus();
  };

  return (
    <View style={styles.screen}>
      <HelperHomeMap
        currentUserMarker={currentUserMarker}
        radiusKm={50}
        isLoading={mapLoading}
        statusMessage={mapError}
      />

      <Pressable
        accessibilityLabel="Open Helper Rewards"
        accessibilityRole="button"
        onPress={() => navigate({ key: 'HelperRewardsOverview', params: { parentTab: 'Home' } })}
        style={styles.rewardsShortcut}
      >
        <Ionicons color="#9d174d" name="sparkles-outline" size={18} />
        <Text style={styles.rewardsShortcutText}>Rewards</Text>
      </Pressable>

      {(isRestricted || unreadSafetyNotice) ? (
        <View
          style={[
            styles.restrictionBanner,
            isRestricted && !restriction?.isSafetyPaused ? styles.restrictionBannerDanger : styles.restrictionBannerWarning,
            { top: androidStatusBarInset + 64 },
          ]}
        >
          <View style={styles.restrictionHeader}>
            <Ionicons
              color={isRestricted && !restriction?.isSafetyPaused ? '#991b1b' : '#92400e'}
              name={isRestricted && !restriction?.isSafetyPaused ? 'ban-outline' : 'warning-outline'}
              size={18}
            />
            <Text
              style={[
                styles.restrictionTitle,
                isRestricted && !restriction?.isSafetyPaused ? styles.restrictionTextDanger : styles.restrictionTextWarning,
              ]}
            >
              {isRestricted
                ? restriction.headline
                : unreadSafetyNotice?.title || 'Account moderation update'}
            </Text>
          </View>
          <Text
            style={[
              styles.restrictionDetail,
              isRestricted && !restriction?.isSafetyPaused ? styles.restrictionDetailDanger : styles.restrictionDetailWarning,
            ]}
          >
            {isRestricted
              ? restriction.detail
              : unreadSafetyNotice?.message}
          </Text>
          {isRestricted && unreadSafetyNotice?.message && unreadSafetyNotice.message !== restriction.detail ? (
            <Text style={styles.restrictionSubDetail}>{unreadSafetyNotice.message}</Text>
          ) : null}
          <View style={styles.restrictionActions}>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                if (unreadSafetyNotice && onOpenNotification) {
                  onOpenNotification(unreadSafetyNotice);
                } else {
                  navigate({ key: 'HelperNotifications', params: { parentTab: 'Profile' } });
                }
              }}
              style={[
                styles.restrictionActionBtn,
                isRestricted && !restriction?.isSafetyPaused ? styles.restrictionActionBtnDanger : styles.restrictionActionBtnWarning,
              ]}
            >
              <Text style={styles.restrictionActionLabel}>View notifications</Text>
            </Pressable>
            {!isRestricted && unreadSafetyNotice ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => setDismissedNoticeId(unreadSafetyNotice.id)}
                style={styles.restrictionDismissBtn}
              >
                <Text style={styles.restrictionDismissLabel}>Dismiss</Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      ) : null}

      <View
        onLayout={(event) => setComposerHeight(event.nativeEvent.layout.height)}
        style={[styles.bottomSheetWrap, { bottom: composerOffset }]}
      >
        {saveError ? (
          <View style={styles.saveErrorCard}>
            <Ionicons color="#991b1b" name="alert-circle" size={16} />
            <Text style={styles.saveErrorText}>{saveError}</Text>
            <Pressable
              accessibilityLabel="Dismiss error"
              accessibilityRole="button"
              onPress={() => actions.clearSaveError?.()}
              hitSlop={8}
            >
              <Ionicons color="#991b1b" name="close" size={16} />
            </Pressable>
          </View>
        ) : null}

        <HelperHomeCallToActionSheet
          disabled={saving}
          needsProfileCompletion={needsProfileCompletion}
          restriction={restriction}
          isOnline={isOnline}
          hasActiveJob={!!activeJob}
          walletAmountLabel={formatCurrency(paymentSummary.unpaidAmount)}
          onPress={handlePrimaryAction}
          onBlockedPress={handlePrimaryAction}
          onGoToActiveJob={() => navigate('ActiveJob')}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    backgroundColor: '#fde7f3',
    flex: 1,
  },
  restrictionBanner: {
    borderRadius: 20,
    borderWidth: 1,
    elevation: 25,
    gap: 6,
    left: 16,
    padding: 14,
    position: 'absolute',
    right: 16,
    shadowColor: '#0f172a',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.14,
    shadowRadius: 12,
    zIndex: 25,
  },
  restrictionBannerDanger: {
    backgroundColor: '#fef2f2',
    borderColor: '#fca5a5',
  },
  restrictionBannerWarning: {
    backgroundColor: '#fffbeb',
    borderColor: '#fcd34d',
  },
  restrictionHeader: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: 8,
  },
  restrictionTitle: {
    flex: 1,
    fontSize: 13,
    fontWeight: '900',
  },
  restrictionTextDanger: {
    color: '#991b1b',
  },
  restrictionTextWarning: {
    color: '#92400e',
  },
  restrictionDetail: {
    fontSize: 12,
    lineHeight: 17,
  },
  restrictionDetailDanger: {
    color: '#7f1d1d',
  },
  restrictionDetailWarning: {
    color: '#78350f',
  },
  restrictionSubDetail: {
    color: '#475569',
    fontSize: 11,
    lineHeight: 16,
  },
  restrictionActions: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 2,
  },
  restrictionActionBtn: {
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  restrictionActionBtnDanger: {
    backgroundColor: '#b91c1c',
  },
  restrictionActionBtnWarning: {
    backgroundColor: '#b45309',
  },
  restrictionActionLabel: {
    color: '#ffffff',
    fontSize: 11,
    fontWeight: '800',
  },
  restrictionDismissBtn: {
    backgroundColor: '#ffffff',
    borderColor: '#cbd5e1',
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  restrictionDismissLabel: {
    color: '#334155',
    fontSize: 11,
    fontWeight: '800',
  },
  saveErrorCard: {
    alignItems: 'center',
    backgroundColor: '#fef2f2',
    borderColor: '#fca5a5',
    borderRadius: 16,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 8,
    marginBottom: 8,
    marginHorizontal: 16,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  saveErrorText: {
    color: '#991b1b',
    flex: 1,
    fontSize: 12,
    fontWeight: '700',
    lineHeight: 17,
  },
  bottomSheetWrap: {
    elevation: 24,
    left: 0,
    position: 'absolute',
    right: 0,
    zIndex: 24,
  },
  rewardsShortcut: {
    alignItems: 'center',
    backgroundColor: '#ffffff',
    borderColor: '#f9a8d4',
    borderRadius: 999,
    borderWidth: 1,
    elevation: 8,
    flexDirection: 'row',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 10,
    position: 'absolute',
    right: 16,
    shadowColor: '#831843',
    shadowOpacity: 0.12,
    shadowRadius: 8,
    top: 16,
  },
  rewardsShortcutText: {
    color: '#9d174d',
    fontSize: 12,
    fontWeight: '900',
  },
});
