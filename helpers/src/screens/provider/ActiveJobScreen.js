import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  Clipboard,
  Image,
  Linking,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import * as Location from 'expo-location';
import { doc, serverTimestamp, updateDoc } from 'firebase/firestore';
import { HelperActiveNavigationMap } from '../../components/app/HelperActiveNavigationMap';
import { HelperMapPlaceholder } from '../../components/app/HelperMapPlaceholder';
import { useAuth } from '../../context/AuthContext';
import { useHelpersApp } from '../../context/HelpersAppContext';
import { getServiceById } from '../../constants/serviceCatalog';
import { getFirebaseClients } from '../../firebase/config';
import {
  isTrackableActiveJobStatus,
  processForegroundActiveTrackingLocation,
  startActiveJobTracking,
  stopActiveJobTracking,
  syncActiveTrackingSession,
} from '../../services/activeJobTrackingService';
import { watchHelperLocation } from '../../services/helperLocationService';
import { submitServiceRequestRating } from '../../services/serviceRequestService';
import { refreshHelperRewards } from '../../services/rewards/rewardClientService';
import { subscribeToLiveTracking } from '../../services/liveTrackingRealtimeService';
import { uploadLocalFile } from '../../services/storageService';
import { colors } from '../../theme/colors';
import { formatCurrency } from '../../utils/payouts';

const ARRIVAL_THRESHOLD_METERS = 50;
const FREE_WAIT_SECONDS = 120;
const ROUTE_MAP_SHEET_CLEARANCE = 156;

function getDistanceInMeters(lat1, lon1, lat2, lon2) {
  if (
    !Number.isFinite(Number(lat1))
    || !Number.isFinite(Number(lon1))
    || !Number.isFinite(Number(lat2))
    || !Number.isFinite(Number(lon2))
  ) {
    return null;
  }

  const R = 6371e3;
  const phi1 = (lat1 * Math.PI) / 180;
  const phi2 = (lat2 * Math.PI) / 180;
  const deltaPhi = ((lat2 - lat1) * Math.PI) / 180;
  const deltaLambda = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(deltaPhi / 2) * Math.sin(deltaPhi / 2)
    + Math.cos(phi1) * Math.cos(phi2) * Math.sin(deltaLambda / 2) * Math.sin(deltaLambda / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return R * c;
}

function normalizeHeading(heading = null) {
  const value = Number(heading);
  if (!Number.isFinite(value)) return null;
  const normalized = value % 360;
  return normalized < 0 ? normalized + 360 : normalized;
}

function getBearingBetweenCoordinates(from, to) {
  const start = normalizeCoordinate(from);
  const end = normalizeCoordinate(to);
  if (!start || !end) return null;

  const lat1 = (start.latitude * Math.PI) / 180;
  const lat2 = (end.latitude * Math.PI) / 180;
  const deltaLng = ((end.longitude - start.longitude) * Math.PI) / 180;
  const y = Math.sin(deltaLng) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2)
    - Math.sin(lat1) * Math.cos(lat2) * Math.cos(deltaLng);
  const bearing = (Math.atan2(y, x) * 180) / Math.PI;
  return normalizeHeading(bearing);
}

function smoothHeading(previousHeading, nextHeading, smoothing = 0.22) {
  const current = normalizeHeading(previousHeading);
  const target = normalizeHeading(nextHeading);
  if (current === null) return target;
  if (target === null) return current;

  const currentRad = (current * Math.PI) / 180;
  const targetRad = (target * Math.PI) / 180;
  const x = Math.cos(currentRad) * (1 - smoothing) + Math.cos(targetRad) * smoothing;
  const y = Math.sin(currentRad) * (1 - smoothing) + Math.sin(targetRad) * smoothing;
  return normalizeHeading((Math.atan2(y, x) * 180) / Math.PI);
}

function normalizeCoordinate(coordinate = null) {
  const latitude = Number(coordinate?.latitude);
  const longitude = Number(coordinate?.longitude);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    return null;
  }

  return { latitude, longitude };
}

function formatDistanceValue(distance) {
  if (!Number.isFinite(distance)) return 'Waiting';

  const kmValue = distance / 1000;
  const rounded = Math.round(kmValue * 10) / 10;
  const display = Number.isInteger(rounded) ? String(rounded.toFixed(0)) : String(rounded);
  return `${display} km`;
}

function formatEta(durationSeconds) {
  if (!Number.isFinite(durationSeconds)) return null;
  return Math.max(1, Math.round(durationSeconds / 60));
}

function getNearestRouteIndex(routeCoordinates = [], currentLocation = null) {
  if (!Array.isArray(routeCoordinates) || !routeCoordinates.length || !currentLocation) {
    return -1;
  }

  return routeCoordinates.reduce((bestIndex, coordinate, index, coordinates) => {
    const currentDistance = getDistanceInMeters(
      currentLocation.latitude,
      currentLocation.longitude,
      coordinate.latitude,
      coordinate.longitude,
    );
    const bestDistance = getDistanceInMeters(
      currentLocation.latitude,
      currentLocation.longitude,
      coordinates[bestIndex]?.latitude,
      coordinates[bestIndex]?.longitude,
    );

    return currentDistance < bestDistance ? index : bestIndex;
  }, 0);
}

function getInitials(name = '') {
  const parts = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  if (!parts.length) return 'C';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase() || 'C';
  return `${parts[0][0] || ''}${parts[1][0] || ''}`.toUpperCase() || 'C';
}

function getStatusMeta(status) {
  const normalized = String(status || '').toLowerCase();

  switch (normalized) {
    case 'accepted':
      return {
        label: 'Preparing to travel',
        detail: 'Accepted. Get ready, then start driving when you are leaving.',
        tone: 'info',
      };
    case 'driving':
    case 'en_route':
      return {
        label: 'Driving',
        detail: 'Travel to the customer destination and follow the route on the map.',
        tone: 'success',
      };
    case 'buying_resources':
      return {
        label: 'Buying resources',
        detail: 'The customer is being updated that you stopped to buy resources.',
        tone: 'warning',
      };
    case 'arrived':
      return {
        label: 'Arrived',
        detail: 'You are within the destination zone. Wait for the customer, then start the job.',
        tone: 'success',
      };
    case 'work_started':
      return {
        label: 'Job in progress',
        detail: 'The service has started. Complete the job when the work is done.',
        tone: 'info',
      };
    case 'completed':
      return {
        label: 'Completed',
        detail: 'This job has been completed.',
        tone: 'success',
      };
    default:
      return {
        label: 'Active job',
        detail: 'Live job updates will appear here.',
        tone: 'info',
      };
  }
}

function getToneStyles(tone) {
  if (tone === 'success') {
    return {
      badgeBg: '#dcfce7',
      badgeText: '#166534',
      cardBg: 'rgba(220,252,231,0.9)',
    };
  }

  if (tone === 'warning') {
    return {
      badgeBg: '#fef3c7',
      badgeText: '#92400e',
      cardBg: 'rgba(254,243,199,0.9)',
    };
  }

  return {
    badgeBg: '#e0f2fe',
    badgeText: '#075985',
    cardBg: 'rgba(224,242,254,0.92)',
  };
}

export function ActiveJobScreen({ navigate, goBack, systemInsets = {} }) {
  const { user } = useAuth();
  const { activeJob, actions, profile, saving, saveError } = useHelpersApp();
  const [currentLocation, setCurrentLocation] = useState(null);
  const [trackingDocument, setTrackingDocument] = useState(null);
  const [navigationHeading, setNavigationHeading] = useState(null);
  const [resolvedCustomerLocation, setResolvedCustomerLocation] = useState(null);
  const [routeCoordinates, setRouteCoordinates] = useState([]);
  const [routeDistanceMeters, setRouteDistanceMeters] = useState(null);
  const [routeDurationSeconds, setRouteDurationSeconds] = useState(null);
  const [navigationSdkDistanceMeters, setNavigationSdkDistanceMeters] = useState(null);
  const [navigationSdkDurationSeconds, setNavigationSdkDurationSeconds] = useState(null);
  const [routeError, setRouteError] = useState('');
  const [isExpanded, setIsExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const [showSafetyModal, setShowSafetyModal] = useState(false);
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [showArrivalConfirmModal, setShowArrivalConfirmModal] = useState(false);
  const [showCompletionModal, setShowCompletionModal] = useState(false);
  const [showRatingModal, setShowRatingModal] = useState(false);
  const [rating, setRating] = useState(5);
  const [ratingComment, setRatingComment] = useState('');
  const [ratingTarget, setRatingTarget] = useState(null);
  const [submittingRating, setSubmittingRating] = useState(false);
  const [proofPhotos, setProofPhotos] = useState([]);
  const [uploadingProof, setUploadingProof] = useState(false);
  const [nowTime, setNowTime] = useState(Date.now());
  const locationSubscriptionRef = useRef(null);
  const previousNavigationLocationRef = useRef(null);
  const activeTrackingRequestIdRef = useRef('');
  const latestTrackedStatusRef = useRef('');
  const keepLocationSharingEnabledRef = useRef(false);
  const scrollOffsetYRef = useRef(0);
  const lastStableRouteSnapshotRef = useRef({
    routeCoordinates: [],
    distanceMeters: null,
    durationSeconds: null,
  });
  const lastActiveJobIdRef = useRef(null);
  const activeJobCoordinate = useMemo(
    () => normalizeCoordinate(activeJob?.location),
    [activeJob?.location],
  );
  const activeJobDestination = resolvedCustomerLocation || activeJobCoordinate || null;
  const { width, height } = useWindowDimensions();
  const isLandscape = width > height;
  const topInset = Math.max(0, Number(systemInsets?.top || 0));
  const bottomInset = Math.max(0, Number(systemInsets?.bottom || 0));

  const collapsedHeight = useMemo(() => Math.min(Math.max(height * 0.34, 280), 340), [height]);
  const maxExpandedHeight = useMemo(() => Math.min(Math.max(height * 0.84, 520), height - 72), [height]);
  const [sheetContentHeight, setSheetContentHeight] = useState(collapsedHeight);
  const expandedHeight = useMemo(
    () => Math.min(Math.max(sheetContentHeight + 12, collapsedHeight), maxExpandedHeight),
    [collapsedHeight, maxExpandedHeight, sheetContentHeight],
  );
  const sheetHeight = useRef(new Animated.Value(collapsedHeight)).current;
  const canScrollExpandedSheet = isExpanded && sheetContentHeight > maxExpandedHeight;

  useEffect(() => {
    latestTrackedStatusRef.current = activeJob?.status || '';
  }, [activeJob?.status]);

  useEffect(() => {
    keepLocationSharingEnabledRef.current = profile?.onlineStatus === 'online';
  }, [profile?.onlineStatus]);

  useEffect(() => {
    previousNavigationLocationRef.current = null;
    setNavigationHeading(null);
  }, [activeJob?.requestId]);

  useEffect(() => {
    if (!activeJob?.id) {
      lastActiveJobIdRef.current = null;
      lastStableRouteSnapshotRef.current = {
        routeCoordinates: [],
        distanceMeters: null,
        durationSeconds: null,
      };
      setProofPhotos([]);
      setShowCancelModal(false);
      setShowCompletionModal(false);
      setShowRatingModal(false);
      return;
    }

    if (lastActiveJobIdRef.current !== activeJob.id) {
      lastActiveJobIdRef.current = activeJob.id;
      lastStableRouteSnapshotRef.current = {
        routeCoordinates: [],
        distanceMeters: null,
        durationSeconds: null,
      };
      setRouteCoordinates([]);
      setRouteDistanceMeters(null);
      setRouteDurationSeconds(null);
      setNavigationSdkDistanceMeters(null);
      setNavigationSdkDurationSeconds(null);
      setRouteError('');
      setTrackingDocument(null);
      setShowCompletionModal(false);
      setShowRatingModal(false);
      setProofPhotos([]);
      setRating(5);
      setRatingComment('');
    }
  }, [activeJob?.id]);

  useEffect(() => {
    if (!currentLocation) {
      previousNavigationLocationRef.current = null;
      setNavigationHeading(null);
      return;
    }

    const nextCoordinate = normalizeCoordinate(currentLocation);
    if (!nextCoordinate) {
      return;
    }

    const previousCoordinate = previousNavigationLocationRef.current;
    const deviceHeading = Number.isFinite(Number(currentLocation?.heading))
      ? smoothHeading(normalizeHeading(currentLocation.heading), normalizeHeading(currentLocation.heading), 0.24)
      : null;
    const travelBearing = previousCoordinate
      ? getBearingBetweenCoordinates(previousCoordinate, nextCoordinate)
      : null;
    const destinationBearing = activeJobDestination
      ? getBearingBetweenCoordinates(nextCoordinate, activeJobDestination)
      : null;
    if (travelBearing !== null) {
      setNavigationHeading((currentHeading) => smoothHeading(currentHeading ?? travelBearing, travelBearing, 0.24));
    } else if (deviceHeading !== null && deviceHeading >= 0) {
      setNavigationHeading((currentHeading) => smoothHeading(currentHeading ?? deviceHeading, deviceHeading, 0.24));
    } else if (destinationBearing !== null) {
      setNavigationHeading((currentHeading) => (Number.isFinite(currentHeading) ? currentHeading : destinationBearing));
    }

    previousNavigationLocationRef.current = nextCoordinate;
  }, [activeJobDestination, currentLocation]);

  useEffect(() => {
    Animated.spring(sheetHeight, {
      toValue: isExpanded ? expandedHeight : collapsedHeight,
      useNativeDriver: false,
      bounciness: 0,
      speed: 18,
    }).start();
  }, [collapsedHeight, expandedHeight, isExpanded, sheetHeight]);

  const panResponder = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, gesture) => {
      const isVertical = Math.abs(gesture.dy) > Math.abs(gesture.dx) && Math.abs(gesture.dy) > 12;
      if (!isVertical || isLandscape) return false;
      if (!isExpanded || !canScrollExpandedSheet) return true;
      return gesture.dy > 0 && scrollOffsetYRef.current <= 0;
    },
    onMoveShouldSetPanResponderCapture: (_, gesture) => {
      const isVertical = Math.abs(gesture.dy) > Math.abs(gesture.dx) && Math.abs(gesture.dy) > 18;
      return isVertical && isExpanded && canScrollExpandedSheet && gesture.dy > 0 && scrollOffsetYRef.current <= 0;
    },
    onPanResponderRelease: (_, gesture) => {
      if (gesture.dy < -30) {
        setIsExpanded(true);
      } else if (gesture.dy > 30) {
        setIsExpanded(false);
      }
    },
  }), [canScrollExpandedSheet, isExpanded, isLandscape]);

  useEffect(() => {
    let active = true;

    if (!activeJob?.requestId) {
      return () => {
        active = false;
      };
    }

    const startWatchingLocation = async () => {
      try {
        locationSubscriptionRef.current = await watchHelperLocation(
          async (location) => {
            if (active) {
              setCurrentLocation(location);
            }

            try {
              const trackingUpdate = await processForegroundActiveTrackingLocation(location);
              const nextRouteCoordinates = trackingUpdate?.routeSnapshot?.routeCoordinates || [];
              const nextDistance = Number.isFinite(Number(trackingUpdate?.routeSnapshot?.distanceMeters))
                ? Number(trackingUpdate.routeSnapshot.distanceMeters)
                : null;
              const nextDuration = Number.isFinite(Number(trackingUpdate?.routeSnapshot?.durationSeconds))
                ? Number(trackingUpdate.routeSnapshot.durationSeconds)
                : null;

              if (active && nextRouteCoordinates.length > 1) {
                lastStableRouteSnapshotRef.current = {
                  routeCoordinates: nextRouteCoordinates,
                  distanceMeters: nextDistance ?? lastStableRouteSnapshotRef.current.distanceMeters,
                  durationSeconds: nextDuration ?? lastStableRouteSnapshotRef.current.durationSeconds,
                };
                setRouteCoordinates(lastStableRouteSnapshotRef.current.routeCoordinates);
                setRouteDistanceMeters(lastStableRouteSnapshotRef.current.distanceMeters);
                setRouteDurationSeconds(lastStableRouteSnapshotRef.current.durationSeconds);
                setRouteError('');
              }
            } catch (error) {
              console.warn('[helpers:active-job-location]', error?.message || error);
            }
          },
          {
            accuracy: Location.Accuracy.BestForNavigation,
            distanceInterval: 5,
            timeInterval: 2000,
          }
        );
      } catch (error) {
        console.warn('[helpers:active-job-location]', error?.message || error);
      }
    };

    startWatchingLocation();

    return () => {
      active = false;
      locationSubscriptionRef.current?.remove?.();
      locationSubscriptionRef.current = null;
    };
  }, [activeJob?.requestId, activeJobDestination]);

  useEffect(() => {
    if (!activeJob?.requestId) {
      setTrackingDocument(null);
      return () => {};
    }

    let cancelled = false;
    let unsubscribe = null;

    subscribeToLiveTracking(activeJob.requestId, (data) => {
      if (cancelled) return;
      setTrackingDocument(data || null);

      const nextHelperLocation = normalizeCoordinate(data?.helperLocation || null);
      if (nextHelperLocation) {
        setCurrentLocation((currentVal) => currentVal || nextHelperLocation);
      }

      const nextCustomerLocation = normalizeCoordinate(data?.customerLocation || data?.routeSnapshot?.lastDestination || null);
      if (nextCustomerLocation) {
        setResolvedCustomerLocation(nextCustomerLocation);
      }

      const nextRouteCoordinates = data?.routeSnapshot?.routeCoordinates || [];
      const nextDistance = Number.isFinite(Number(data?.distanceMeters))
        ? Number(data.distanceMeters)
        : null;
      const nextDuration = Number.isFinite(Number(data?.durationSeconds))
        ? Number(data.durationSeconds)
        : null;

      if (nextRouteCoordinates.length > 1) {
        lastStableRouteSnapshotRef.current = {
          routeCoordinates: nextRouteCoordinates,
          distanceMeters: nextDistance ?? lastStableRouteSnapshotRef.current.distanceMeters,
          durationSeconds: nextDuration ?? lastStableRouteSnapshotRef.current.durationSeconds,
        };
        setRouteCoordinates(lastStableRouteSnapshotRef.current.routeCoordinates);
        setRouteDistanceMeters(lastStableRouteSnapshotRef.current.distanceMeters);
        setRouteDurationSeconds(lastStableRouteSnapshotRef.current.durationSeconds);
        setRouteError('');
      } else if (nextDistance !== null || nextDuration !== null) {
        setRouteDistanceMeters(nextDistance ?? lastStableRouteSnapshotRef.current.distanceMeters);
        setRouteDurationSeconds(nextDuration ?? lastStableRouteSnapshotRef.current.durationSeconds);
      }
    }, (error) => {
      if (cancelled) return;
      console.warn('[helpers:active-job-live]', error?.message || error);
    })
      .then((nextUnsubscribe) => {
        unsubscribe = nextUnsubscribe;
      })
      .catch((error) => {
        if (cancelled) return;
        console.warn('[helpers:active-job-live]', error?.message || error);
      });

    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [activeJob?.requestId]);

  useEffect(() => {
    let cancelled = false;

    const syncActiveTracking = async () => {
      if (!user?.uid) {
        if (activeTrackingRequestIdRef.current) {
          activeTrackingRequestIdRef.current = '';
          await stopActiveJobTracking({
            finalStatus: 'signed_out',
            keepLocationSharingEnabled: keepLocationSharingEnabledRef.current,
          }).catch((error) => console.warn('[helpers:active-job-stop]', error?.message || error));
        }
        return;
      }

      if (
        !activeJob?.requestId
        || !activeJobDestination
        || !isTrackableActiveJobStatus(activeJob.status)
      ) {
        if (activeTrackingRequestIdRef.current) {
          activeTrackingRequestIdRef.current = '';
          await stopActiveJobTracking({
            finalStatus: activeJob?.status || 'inactive',
            keepLocationSharingEnabled: keepLocationSharingEnabledRef.current,
          }).catch((error) => console.warn('[helpers:active-job-stop]', error?.message || error));
        }
        return;
      }

      const destination = {
        latitude: activeJobDestination.latitude,
        longitude: activeJobDestination.longitude,
        address: activeJob.address || '',
      };

      if (activeTrackingRequestIdRef.current !== activeJob.requestId) {
        if (activeTrackingRequestIdRef.current) {
          await stopActiveJobTracking({
            finalStatus: latestTrackedStatusRef.current || 'switched_job',
            keepLocationSharingEnabled: keepLocationSharingEnabledRef.current,
          }).catch((error) => console.warn('[helpers:active-job-switch-stop]', error?.message || error));
        }

        await startActiveJobTracking({
          requestId: activeJob.requestId,
          helperId: user.uid,
          customerId: activeJob.customerId || '',
          destination,
          status: activeJob.status,
        }).catch((error) => {
          if (!cancelled) {
            console.warn('[helpers:active-job-start]', error?.message || error);
            setRouteError(error?.message || 'Unable to start active job tracking.');
          }
        });

        if (!cancelled) {
          activeTrackingRequestIdRef.current = activeJob.requestId;
        }
        return;
      }

      await syncActiveTrackingSession({
        requestId: activeJob.requestId,
        helperId: user.uid,
        customerId: activeJob.customerId || '',
        destination,
        status: activeJob.status,
      }).catch((error) => console.warn('[helpers:active-job-sync]', error?.message || error));
    };

    syncActiveTracking();

    return () => {
      cancelled = true;
    };
  }, [
    activeJob?.address,
    activeJob?.customerId,
    activeJob?.requestId,
    activeJob?.status,
    activeJobDestination,
    user?.uid,
  ]);

  useEffect(() => {
    let interval = null;
    if (activeJob?.status === 'arrived') {
      interval = setInterval(() => {
        setNowTime(Date.now());
      }, 1000);
    }

    return () => {
      if (interval) clearInterval(interval);
    };
  }, [activeJob?.status]);

  useEffect(() => {
    if (activeJob) {
      setRatingTarget({
        requestId: activeJob.requestId || activeJob.id,
        customerId: activeJob.customerId || '',
        customerName: activeJob.customerName,
      });
    }
  }, [activeJob]);

  useEffect(() => {
    let cancelled = false;

    if (activeJobCoordinate) {
      setResolvedCustomerLocation(null);
      return () => {
        cancelled = true;
      };
    }

    const addressText = String(activeJob?.address || activeJob?.raw?.requestPayload?.serviceAddress || '').trim();
    if (!addressText) {
      setResolvedCustomerLocation(null);
      return () => {
        cancelled = true;
      };
    }

    Location.geocodeAsync(addressText)
      .then((matches) => {
        if (cancelled) return;
        const [firstMatch] = Array.isArray(matches) ? matches : [];
        setResolvedCustomerLocation(normalizeCoordinate(firstMatch));
      })
      .catch(() => {
        if (cancelled) return;
        setResolvedCustomerLocation(null);
      });

    return () => {
      cancelled = true;
    };
  }, [activeJob?.address, activeJob?.raw?.requestPayload?.serviceAddress, activeJobCoordinate]);

  useEffect(() => {
    if (!activeJob?.id) {
      lastStableRouteSnapshotRef.current = {
        routeCoordinates: [],
        distanceMeters: null,
        durationSeconds: null,
      };
      setRouteCoordinates([]);
      setRouteDistanceMeters(null);
      setRouteDurationSeconds(null);
      setNavigationSdkDistanceMeters(null);
      setNavigationSdkDurationSeconds(null);
      setRouteError('');
      setTrackingDocument(null);
      return () => {};
    }
  }, [activeJob?.id, activeJobDestination]);

  const arrivalDistance = useMemo(() => {
    if (!currentLocation || !activeJobDestination) return null;
    return getDistanceInMeters(
      currentLocation.latitude,
      currentLocation.longitude,
      activeJobDestination.latitude,
      activeJobDestination.longitude,
    );
  }, [activeJobDestination, currentLocation]);

  useEffect(() => {
    if (
      activeJob
      && ['driving', 'en_route', 'buying_resources'].includes(String(activeJob.status || '').toLowerCase())
      && Number.isFinite(arrivalDistance)
      && arrivalDistance <= ARRIVAL_THRESHOLD_METERS
    ) {
      actions.updateActiveJobStatus('arrived');
    }
  }, [actions, activeJob, arrivalDistance]);

  const waitInfo = useMemo(() => {
    if (activeJob?.status !== 'arrived' || !activeJob?.raw?.arrivedAt) {
      return { elapsedSeconds: 0, waitMinutes: 0, waitFee: 0, isGrace: true };
    }

    let arrivedAtMs = 0;
    if (typeof activeJob.raw.arrivedAt.toMillis === 'function') {
      arrivedAtMs = activeJob.raw.arrivedAt.toMillis();
    } else if (activeJob.raw.arrivedAt.seconds) {
      arrivedAtMs = activeJob.raw.arrivedAt.seconds * 1000;
    } else {
      arrivedAtMs = Date.parse(activeJob.raw.arrivedAt);
    }

    if (Number.isNaN(arrivedAtMs)) {
      return { elapsedSeconds: 0, waitMinutes: 0, waitFee: 0, isGrace: true };
    }

    const elapsedSeconds = Math.max(0, Math.floor((nowTime - arrivedAtMs) / 1000));
    const isGrace = elapsedSeconds <= FREE_WAIT_SECONDS;
    const waitMinutes = Number((elapsedSeconds / 60).toFixed(2));
    const waitFee = waitMinutes > 2 ? Math.round(waitMinutes - 2) * 1.0 : 0;

    return {
      elapsedSeconds,
      waitMinutes,
      waitFee,
      isGrace,
    };
  }, [activeJob, nowTime]);

  const routeSteps = useMemo(
    () => (Array.isArray(trackingDocument?.routeSteps) ? trackingDocument.routeSteps : []),
    [trackingDocument?.routeSteps],
  );
  const navigationHint = useMemo(() => {
    if (!currentLocation || !activeJobDestination) {
      return null;
    }

    if (routeSteps.length) {
      const nearestIndex = getNearestRouteIndex(routeCoordinates, currentLocation);
      if (nearestIndex >= 0) {
        const nextStep = routeSteps.find((step) => Number(step?.endIndex || 0) >= nearestIndex) || routeSteps[0];
        const instruction = String(nextStep?.instruction || nextStep?.maneuver || '').trim();
        const stepDistance = Number.isFinite(Number(nextStep?.distanceMeters)) ? Number(nextStep.distanceMeters) : null;

        if (instruction || stepDistance) {
          return {
            instruction: instruction || 'Continue on route',
            distance: stepDistance,
          };
        }
      }
    }

    return {
      instruction: activeJob?.status === 'arrived' ? 'Arrived' : 'Continue on route',
      distance: Number.isFinite(routeDistanceMeters)
        ? routeDistanceMeters
        : getDistanceInMeters(
          currentLocation.latitude,
          currentLocation.longitude,
          activeJobDestination.latitude,
          activeJobDestination.longitude,
        ),
    };
  }, [activeJob?.status, activeJobDestination, currentLocation, routeCoordinates, routeDistanceMeters, routeSteps]);
  const statusMeta = useMemo(() => getStatusMeta(activeJob?.status), [activeJob?.status]);
  const toneStyles = useMemo(() => getToneStyles(statusMeta.tone), [statusMeta.tone]);
  const normalizedJobStatus = String(activeJob?.status || '').toLowerCase();
  const shouldUseNavigationCamera = ['driving', 'en_route', 'buying_resources'].includes(normalizedJobStatus);
  const useGoogleNavigation = Platform.OS === 'android' && Boolean(activeJobDestination);
  const canCancelJob = String(activeJob?.status || '').toLowerCase() !== 'completed';
  const distance = useMemo(() => {
    if (useGoogleNavigation && Number.isFinite(navigationSdkDistanceMeters)) {
      return navigationSdkDistanceMeters;
    }
    return Number.isFinite(routeDistanceMeters) ? routeDistanceMeters : null;
  }, [navigationSdkDistanceMeters, routeDistanceMeters, useGoogleNavigation]);
  const etaMinutes = useMemo(() => {
    if (useGoogleNavigation && Number.isFinite(navigationSdkDurationSeconds)) {
      return formatEta(navigationSdkDurationSeconds);
    }
    return formatEta(routeDurationSeconds);
  }, [navigationSdkDurationSeconds, routeDurationSeconds, useGoogleNavigation]);
  const routeMapBottomInset = isLandscape
    ? 24
    : (isExpanded ? expandedHeight : collapsedHeight) + bottomInset + ROUTE_MAP_SHEET_CLEARANCE;
  const serviceName = useMemo(
    () => getServiceById(activeJob?.serviceId)?.name || 'Service request',
    [activeJob?.serviceId],
  );
  const statusDetail = activeJob?.statusDetail || statusMeta.detail;
  const effectiveWaitFee = useMemo(() => {
    const explicitWaitingCost = Number(
      activeJob?.raw?.pricingSnapshot?.waitingCost
      ?? activeJob?.raw?.waitingCost
      ?? 0,
    );
    if (Number.isFinite(explicitWaitingCost) && explicitWaitingCost > 0) {
      return explicitWaitingCost;
    }

    const arrivedAt = activeJob?.raw?.arrivedAt;
    if (!arrivedAt) {
      return 0;
    }

    let arrivedAtMs = 0;
    if (typeof arrivedAt?.toMillis === 'function') {
      arrivedAtMs = arrivedAt.toMillis();
    } else if (typeof arrivedAt?.seconds === 'number') {
      arrivedAtMs = arrivedAt.seconds * 1000;
    } else {
      arrivedAtMs = Date.parse(arrivedAt);
    }

    if (!Number.isFinite(arrivedAtMs) || arrivedAtMs <= 0) {
      return 0;
    }

    const workStartedAt = activeJob?.raw?.workStartedAt;
    let workStartedAtMs = 0;
    if (typeof workStartedAt?.toMillis === 'function') {
      workStartedAtMs = workStartedAt.toMillis();
    } else if (typeof workStartedAt?.seconds === 'number') {
      workStartedAtMs = workStartedAt.seconds * 1000;
    } else if (workStartedAt) {
      workStartedAtMs = Date.parse(workStartedAt);
    }

    const waitEndMs = Number.isFinite(workStartedAtMs) && workStartedAtMs > arrivedAtMs
      ? workStartedAtMs
      : normalizedJobStatus === 'arrived'
        ? nowTime
        : 0;
    if (!waitEndMs || waitEndMs <= arrivedAtMs) {
      return 0;
    }

    const waitingMinutes = Number(((waitEndMs - arrivedAtMs) / 60000).toFixed(2));
    if (!Number.isFinite(waitingMinutes) || waitingMinutes <= 2) {
      return 0;
    }

    return Math.round(waitingMinutes - 2) * 1.0;
  }, [activeJob?.raw?.arrivedAt, activeJob?.raw?.pricingSnapshot?.waitingCost, activeJob?.raw?.waitingCost, activeJob?.raw?.workStartedAt, normalizedJobStatus, nowTime]);
  const isVerificationJob = Boolean(activeJob?.isVerificationJob || activeJob?.raw?.isVerificationJob);
  const finalPriceAmount = useMemo(
    () => (isVerificationJob
      ? 0
      : Number((Number(activeJob?.totalAmount || 0) + Number(effectiveWaitFee || 0)).toFixed(2))),
    [activeJob?.totalAmount, effectiveWaitFee, isVerificationJob],
  );

  const customerMarkers = activeJobDestination && activeJob
    ? [{
        id: activeJob.id || 'customer-destination',
        coordinate: activeJobDestination,
        initials: activeJob.customerName || 'Customer',
        profilePhoto: activeJob.customerPhoto || null,
      }]
    : [];

  const handleCopyAddress = () => {
    if (!activeJob?.address) return;
    Clipboard.setString(activeJob.address);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleOpenNavigation = () => {
    if (!activeJobDestination) return;
    const { latitude, longitude } = activeJobDestination;
    const label = encodeURIComponent(activeJob.customerName || 'Customer');
    const url = Platform.select({
      ios: `maps:0,0?q=${label}@${latitude},${longitude}`,
      android: `geo:0,0?q=${latitude},${longitude}(${label})`,
      default: `https://www.google.com/maps/search/?api=1&query=${latitude},${longitude}`,
    });

    Linking.canOpenURL(url).then((supported) => {
      if (supported) {
        Linking.openURL(url);
      } else {
        Linking.openURL(`https://www.google.com/maps/search/?api=1&query=${latitude},${longitude}`);
      }
    });
  };

  const handleCallCustomer = () => {
    if (!activeJob?.customerPhone) {
      Alert.alert('Phone unavailable', 'The customer phone number is not available for this job.');
      return;
    }

    Linking.openURL(`tel:${activeJob.customerPhone}`);
  };

  const handleStatusChange = async (nextStatus) => {
    const success = await actions.updateActiveJobStatus(nextStatus);
    if (!success) {
      Alert.alert('Update failed', 'Unable to update the job status right now.');
    }
  };

  const handleManualArrival = () => {
    if (Number.isFinite(distance) && distance > ARRIVAL_THRESHOLD_METERS) {
      setShowArrivalConfirmModal(true);
    } else {
      handleStatusChange('arrived');
    }
  };

  const handleCancelSubmit = async () => {
    if (!cancelReason.trim()) {
      Alert.alert('Reason required', 'Please explain why you need to cancel this job.');
      return;
    }

    const currentStatus = String(activeJob?.status || '').trim().toLowerCase();
    const canRateAfterCancel = ['arrived', 'work_started'].includes(currentStatus)
      || Boolean(activeJob?.arrivedAt || activeJob?.workStartedAt);
    const closedJob = activeJob
      ? {
          requestId: activeJob.requestId || activeJob.id,
          customerId: activeJob.customerId || '',
          customerName: activeJob.customerName || 'customer',
        }
      : null;
    const success = await actions.cancelActiveJob(cancelReason);
    if (success) {
      setShowCancelModal(false);
      setCancelReason('');
      setShowCompletionModal(false);
      setProofPhotos([]);
      if (canRateAfterCancel && closedJob?.customerId) {
        setRatingTarget(closedJob);
        setShowRatingModal(true);
      } else {
        goBack('Home');
      }
      return;
    }

    Alert.alert('Cancel failed', 'Unable to cancel this job right now.');
  };

  const handleNavigationMetricsChange = ({ distanceMeters: nextDistance, durationSeconds: nextDuration } = {}) => {
    setNavigationSdkDistanceMeters(Number.isFinite(Number(nextDistance)) ? Number(nextDistance) : null);
    setNavigationSdkDurationSeconds(Number.isFinite(Number(nextDuration)) ? Number(nextDuration) : null);
  };

  const dismissRatingModal = () => {
    setShowRatingModal(false);
    setRating(5);
    setRatingComment('');
    goBack('Home');
  };

  const handleSubmitRating = async (scoreOverride = null) => {
    if (!ratingTarget?.requestId) {
      dismissRatingModal();
      return;
    }

    try {
      setSubmittingRating(true);
      const nextScore = Number(scoreOverride ?? rating);
      setRating(nextScore);
      await submitServiceRequestRating({
        requestId: ratingTarget.requestId,
        score: nextScore,
        comment: '',
      });
      refreshHelperRewards().catch((error) => {
        console.warn('Helper reward refresh after rating failed:', error.message);
      });
      dismissRatingModal();
    } catch (error) {
      Alert.alert('Rating failed', error.message || 'Unable to submit the rating right now.');
    } finally {
      setSubmittingRating(false);
    }
  };

  const normalizeProofAsset = (asset = {}) => ({
    uri: String(asset?.uri || '').trim(),
    fileName: String(asset?.fileName || asset?.uri?.split('/').pop() || `job-proof-${Date.now()}.jpg`).trim(),
    mimeType: String(asset?.mimeType || 'image/jpeg').trim(),
    width: Number(asset?.width || 0),
    height: Number(asset?.height || 0),
  });

  const appendProofAssets = (assets = []) => {
    const nextAssets = assets
      .map(normalizeProofAsset)
      .filter((asset) => asset.uri)
      .slice(0, 10);

    if (!nextAssets.length) return;

    setProofPhotos((current) => [...current, ...nextAssets].slice(0, 10));
  };

  const handlePickProofFromLibrary = async () => {
    try {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (permission?.status !== 'granted') {
        Alert.alert('Photos required', 'Gallery access is required to attach work proof photos.');
        return;
      }

      const result = await ImagePicker.launchImageLibraryAsync({
        allowsMultipleSelection: true,
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        quality: 0.8,
        selectionLimit: 10,
      });

      if (result.canceled) return;
      appendProofAssets(result.assets || []);
    } catch (error) {
      Alert.alert('Photo selection failed', error.message || 'Unable to open the gallery right now.');
    }
  };

  const handleCaptureProofPhoto = async () => {
    try {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (permission?.status !== 'granted') {
        Alert.alert('Camera required', 'Camera access is required to capture work proof photos.');
        return;
      }

      const result = await ImagePicker.launchCameraAsync({
        cameraType: ImagePicker.CameraType.back,
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        quality: 0.8,
      });

      if (result.canceled) return;
      appendProofAssets(result.assets || []);
    } catch (error) {
      Alert.alert('Camera failed', error.message || 'Unable to open the camera right now.');
    }
  };

  const removeProofPhoto = (uri) => {
    setProofPhotos((current) => current.filter((photo) => photo.uri !== uri));
  };

  const uploadCompletionProofPhotos = async () => {
    if (!activeJob?.requestId || !user?.uid || !proofPhotos.length) {
      throw new Error('Add at least one proof photo before finalizing this job.');
    }

    setUploadingProof(true);
    try {
      const uploads = [];
      for (const [index, photo] of proofPhotos.entries()) {
        const upload = await uploadLocalFile({
          userId: user.uid,
          fileUri: photo.uri,
          fileName: photo.fileName || `job-proof-${index + 1}.jpg`,
          mimeType: photo.mimeType || 'image/jpeg',
          pathPrefix: 'helper-completion-proof',
          objectPath: `helper-completion-proof/${user.uid}/${activeJob.requestId}/${Date.now()}-${index + 1}-${photo.fileName || 'proof.jpg'}`,
        });
        uploads.push(upload);
      }

      const { db } = getFirebaseClients();
      await updateDoc(doc(db, 'serviceRequests', activeJob.requestId), {
        completionProofAttachments: uploads,
        completionProofCount: uploads.length,
        completionProofCapturedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      return uploads;
    } finally {
      setUploadingProof(false);
    }
  };

  const handleCompleteJob = async () => {
    try {
      if (!proofPhotos.length) {
        Alert.alert('Proof required', 'Please add at least one photo before finalizing this job.');
        return;
      }

      const closedJob = activeJob
        ? {
            requestId: activeJob.requestId || activeJob.id,
            customerId: activeJob.customerId || '',
            customerName: activeJob.customerName || 'customer',
          }
        : null;
      await uploadCompletionProofPhotos();
      const success = await actions.completeActiveJobWithBilling();
      if (!success) {
        Alert.alert('Completion failed', 'Unable to complete this job right now.');
        return;
      }

      refreshHelperRewards().catch((error) => {
        console.warn('Helper reward refresh after completion failed:', error.message);
      });

      setShowCompletionModal(false);
      setProofPhotos([]);
      setRatingTarget(closedJob);
      setShowRatingModal(true);
    } catch (error) {
      Alert.alert('Error', error.message || 'Unable to complete this job.');
    }
  };

  const renderRatingModal = () => (
    <Modal visible={showRatingModal} animationType="fade">
      <View style={[styles.ratingOverlay, { paddingTop: topInset + 18, paddingBottom: bottomInset + 28 }]}>
        <Pressable accessibilityRole="button" onPress={dismissRatingModal} style={styles.ratingCloseButton}>
          <Ionicons color={colors.text} name="close" size={26} />
        </Pressable>
        <View style={styles.ratingCard}>
          <Text style={styles.ratingTitle}>Rate {ratingTarget?.customerName || 'customer'}</Text>
          <Text style={styles.ratingCopy}>Leave quick feedback about this job experience.</Text>
          <View style={styles.starRow}>
            {[1, 2, 3, 4, 5].map((star) => (
              <Pressable key={star} onPress={() => handleSubmitRating(star)} disabled={submittingRating}>
                <Ionicons name={star <= rating ? 'star' : 'star-outline'} size={34} color="#eab308" />
              </Pressable>
            ))}
          </View>
          {submittingRating ? (
            <ActivityIndicator color={colors.brand} size="large" style={{ marginTop: 8 }} />
          ) : null}
        </View>
      </View>
    </Modal>
  );

  if (!activeJob) {
    return (
      <>
        <View style={[styles.emptyContainer, { paddingBottom: bottomInset, paddingTop: topInset }]}>
          <Ionicons name="checkmark-circle-outline" size={64} color={colors.success} />
          <Text style={styles.emptyTitle}>Job closed</Text>
          <Text style={styles.emptyCopy}>This active job has been completed or canceled.</Text>
          {!showRatingModal ? (
            <Pressable style={styles.primaryAction} onPress={() => goBack('Home')}>
              <Text style={styles.primaryActionText}>Back to dashboard</Text>
            </Pressable>
          ) : null}
        </View>
        {renderRatingModal()}
      </>
    );
  }

  const renderWaitCard = () => {
    const mins = Math.floor(waitInfo.elapsedSeconds / 60);
    const secs = waitInfo.elapsedSeconds % 60;

    if (waitInfo.isGrace) {
      const remainingSeconds = FREE_WAIT_SECONDS - waitInfo.elapsedSeconds;
      const remMins = Math.floor(Math.max(0, remainingSeconds) / 60);
      const remSecs = Math.max(0, remainingSeconds) % 60;

      return (
        <View style={[styles.infoBanner, styles.graceBanner]}>
          <Ionicons name="time-outline" size={18} color="#1e40af" />
          <View style={styles.infoBannerBody}>
            <Text style={styles.infoBannerTitle}>Free waiting time active</Text>
            <Text style={styles.infoBannerText}>{`${remMins}m ${remSecs}s remaining before wait fees begin`}</Text>
          </View>
        </View>
      );
    }

    return (
      <View style={[styles.infoBanner, styles.feeBanner]}>
        <Ionicons name="alert-circle-outline" size={18} color="#991b1b" />
        <View style={styles.infoBannerBody}>
          <Text style={styles.infoBannerTitleDanger}>Wait fee accruing</Text>
          <Text style={styles.infoBannerTextDanger}>
            {`${formatCurrency(waitInfo.waitFee)} after ${mins}m ${secs}s of waiting`}
          </Text>
        </View>
      </View>
    );
  };

  const renderActions = () => {
    if (activeJob.status === 'accepted') {
      return (
        <View style={styles.actionGroup}>
          <Pressable style={styles.primaryAction} onPress={() => handleStatusChange('driving')}>
            <Ionicons name="car-outline" size={18} color="#ffffff" />
            <Text style={styles.primaryActionText}>Start driving</Text>
          </Pressable>
          <Pressable style={styles.secondaryAction} onPress={() => handleStatusChange('buying_resources')}>
            <Ionicons name="cart-outline" size={18} color={colors.text} />
            <Text style={styles.secondaryActionText}>Buying resources</Text>
          </Pressable>
        </View>
      );
    }

    if (['driving', 'en_route'].includes(String(activeJob.status || '').toLowerCase())) {
      return (
        <View style={styles.actionGroup}>
          <Pressable style={styles.primaryAction} onPress={handleManualArrival}>
            <Ionicons name="pin-outline" size={18} color="#ffffff" />
            <Text style={styles.primaryActionText}>Mark arrived</Text>
          </Pressable>
          <Pressable style={styles.secondaryAction} onPress={() => handleStatusChange('buying_resources')}>
            <Ionicons name="cart-outline" size={18} color={colors.text} />
            <Text style={styles.secondaryActionText}>Buying resources</Text>
          </Pressable>
        </View>
      );
    }

    if (activeJob.status === 'buying_resources') {
      return (
        <View style={styles.actionGroup}>
          <Pressable style={styles.primaryAction} onPress={() => handleStatusChange('driving')}>
            <Ionicons name="car-outline" size={18} color="#ffffff" />
            <Text style={styles.primaryActionText}>Resume driving</Text>
          </Pressable>
          <Pressable style={styles.secondaryAction} onPress={handleManualArrival}>
            <Ionicons name="pin-outline" size={18} color={colors.text} />
            <Text style={styles.secondaryActionText}>Mark arrived</Text>
          </Pressable>
        </View>
      );
    }

    const pendingAdjustment = activeJob.pendingPriceAdjustment || activeJob.raw?.pendingPriceAdjustment || null;
    const adjustmentStatus = String(pendingAdjustment?.status || '').toLowerCase();
    const adjustmentExpiresAtMs = Number(pendingAdjustment?.expiresAtMs || 0);
    const isAwaitingAdjustmentConfirm = adjustmentStatus === 'awaiting_customer_confirmation'
      && (adjustmentExpiresAtMs <= 0 || adjustmentExpiresAtMs > Date.now());
    const openAdjustmentDetails = () => {
      if (typeof navigate === 'function') {
        navigate({
          key: 'JobDetails',
          params: {
            requestId: activeJob.requestId || activeJob.id,
            parentTab: 'Services',
            openAdjustment: true,
            backTo: 'ActiveJob',
          },
        });
      }
    };

    const renderAdjustmentBanner = () => {
      if (isAwaitingAdjustmentConfirm) {
        return (
          <View style={[styles.infoBanner, { backgroundColor: '#fef3c7', borderColor: '#fcd34d' }]}>
            <Ionicons name="time-outline" size={18} color="#92400e" />
            <View style={styles.infoBannerBody}>
              <Text style={[styles.infoBannerTitle, { color: '#92400e' }]}>
                {`Waiting for customer to confirm ${formatCurrency(pendingAdjustment.negotiatedTotal)}`}
              </Text>
              <Text style={[styles.infoBannerText, { color: '#78350f' }]}>
                Sent via WhatsApp. Tap Adjust service / price to resend or withdraw.
              </Text>
            </View>
          </View>
        );
      }
      if (adjustmentStatus === 'confirmed') {
        return (
          <View style={[styles.infoBanner, { backgroundColor: '#dcfce7', borderColor: '#86efac' }]}>
            <Ionicons name="checkmark-circle-outline" size={18} color="#166534" />
            <View style={styles.infoBannerBody}>
              <Text style={[styles.infoBannerTitle, { color: '#166534' }]}>
                {`Customer confirmed ${formatCurrency(pendingAdjustment.negotiatedTotal)}`}
              </Text>
              <Text style={[styles.infoBannerText, { color: '#15803d' }]}>
                Updated service details and final total are locked for billing.
              </Text>
            </View>
          </View>
        );
      }
      return null;
    };

    if (activeJob.status === 'arrived') {
      return (
        <View style={styles.actionGroup}>
          {renderWaitCard()}
          {!isVerificationJob ? renderAdjustmentBanner() : null}
          <Pressable style={styles.primaryAction} onPress={() => handleStatusChange('work_started')}>
            <Ionicons name="play-outline" size={18} color="#ffffff" />
            <Text style={styles.primaryActionText}>Job started</Text>
          </Pressable>
          {!isVerificationJob && typeof navigate === 'function' ? (
            <Pressable style={styles.secondaryAction} onPress={openAdjustmentDetails}>
              <Ionicons name="swap-horizontal-outline" size={18} color={colors.brandDark} />
              <Text style={styles.secondaryActionText}>Adjust service / price</Text>
            </Pressable>
          ) : null}
        </View>
      );
    }

    if (activeJob.status === 'work_started') {
      return (
        <View style={styles.actionGroup}>
          {!isVerificationJob ? renderAdjustmentBanner() : null}
          <View style={[styles.infoBanner, { backgroundColor: '#eff6ff', borderColor: '#bfdbfe' }]}>
            <Ionicons name="build-outline" size={18} color="#1d4ed8" />
            <View style={styles.infoBannerBody}>
              <Text style={styles.infoBannerTitle}>
                {isVerificationJob ? 'Verification job in progress' : 'Job in progress'}
              </Text>
              <Text style={styles.infoBannerText}>
                {isVerificationJob
                  ? 'Complete the work at R0 so the customer can verify you for this service option.'
                  : 'Complete the work, then confirm the job is done.'}
              </Text>
            </View>
          </View>
          {!isVerificationJob && typeof navigate === 'function' ? (
            <Pressable style={styles.secondaryAction} onPress={openAdjustmentDetails}>
              <Ionicons name="swap-horizontal-outline" size={18} color={colors.brandDark} />
              <Text style={styles.secondaryActionText}>Adjust service / price</Text>
            </Pressable>
          ) : null}
          <Pressable
            style={[styles.primaryAction, isAwaitingAdjustmentConfirm && styles.disabledAction]}
            onPress={() => {
              if (isAwaitingAdjustmentConfirm) {
                Alert.alert(
                  'Waiting for customer confirmation',
                  'Ask the customer to confirm the adjusted price on WhatsApp, or tap "Adjust service / price" and choose "Price not agreed" first.',
                );
                return;
              }
              setShowCompletionModal(true);
            }}
          >
            <Ionicons name="checkmark-outline" size={18} color="#ffffff" />
            <Text style={styles.primaryActionText}>Done</Text>
          </Pressable>
        </View>
      );
    }

    return null;
  };

  const renderCancelAction = () => {
    if (!canCancelJob) return null;

    return (
      <View style={styles.inlineFooterActions}>
        <Pressable style={styles.textSecondaryAction} onPress={() => setShowSafetyModal(true)}>
          <Text style={styles.textSecondaryActionLabel}>Safety guidelines</Text>
        </Pressable>
        <Pressable style={styles.textDangerAction} onPress={() => setShowCancelModal(true)}>
          <Text style={styles.textDangerActionLabel}>Cancel job</Text>
        </Pressable>
      </View>
    );
  };

  const renderContent = ({ expanded = false }) => (
    <>
      <View style={styles.sheetHandleWrap} {...(!isLandscape ? panResponder.panHandlers : {})}>
        <Pressable style={styles.sheetHandleButton} onPress={() => setIsExpanded((current) => !current)}>
          <View style={styles.sheetHandle} />
        </Pressable>
      </View>

      <View style={styles.metricsRow}>
        <View style={[styles.metricChip, { backgroundColor: toneStyles.badgeBg, borderColor: toneStyles.badgeBg }]}>
          <Text style={[styles.metricValue, { color: toneStyles.badgeText }]}>{formatDistanceValue(distance)}</Text>
        </View>
        <View style={[styles.metricChip, { backgroundColor: toneStyles.badgeBg, borderColor: toneStyles.badgeBg }]}>
          <Text style={[styles.metricValue, { color: toneStyles.badgeText }]}>{etaMinutes !== null ? `${etaMinutes} min` : 'Waiting'}</Text>
        </View>
        <View style={[styles.metricChip, { backgroundColor: toneStyles.badgeBg, borderColor: toneStyles.badgeBg }]}>
          <Text style={[styles.statusBadgeText, { color: toneStyles.badgeText }]}>
            {statusMeta.label}
          </Text>
        </View>
      </View>
      <Text style={styles.sheetSubtitle} numberOfLines={expanded ? 3 : 2}>{statusDetail}</Text>

      {renderActions()}

      {expanded ? (
        <>
          <View style={styles.personCard}>
            <View style={styles.avatarWrap}>
              {activeJob.customerPhoto ? (
                <Image source={{ uri: activeJob.customerPhoto }} style={styles.avatarImage} />
              ) : (
                <View style={styles.avatarFallback}>
                  <Text style={styles.avatarInitials}>{getInitials(activeJob.customerName)}</Text>
                </View>
              )}
            </View>
            <View style={styles.personMeta}>
              <Text style={styles.personLabel}>Customer</Text>
              <Text style={styles.personName}>{activeJob.customerName}</Text>
            </View>
            <Pressable style={styles.iconAction} onPress={handleCallCustomer}>
              <Ionicons name="call-outline" size={18} color={colors.brandDark} />
            </Pressable>
          </View>

          <View style={styles.divider} />

          <Text style={styles.sectionTitle}>Destination</Text>
          <View style={styles.addressCard}>
            <View style={styles.addressBody}>
              <Ionicons name="location-outline" size={18} color={colors.brand} />
              <Text style={styles.addressText}>{activeJob.address || 'Location pending'}</Text>
            </View>
            <View style={styles.addressActions}>
              <Pressable style={styles.smallAction} onPress={handleCopyAddress}>
                <Text style={styles.smallActionText}>{copied ? 'Copied' : 'Copy'}</Text>
              </Pressable>
              <Pressable style={styles.smallAction} onPress={handleOpenNavigation}>
                <Text style={styles.smallActionText}>Open in maps</Text>
              </Pressable>
            </View>
          </View>

          <View style={styles.metaGrid}>
            <View style={styles.metaCard}>
              <Text style={styles.metaLabel}>Requested offerings</Text>
              <Text style={styles.metaValue}>
                {(activeJob.requestedServiceOfferings || []).join(', ') || 'Service details will appear here.'}
              </Text>
            </View>
            <View style={styles.metaCard}>
              <Text style={styles.metaLabel}>Price details</Text>
              <Text style={styles.metaValue}>
                {isVerificationJob
                  ? `${serviceName}\nVerification Job\nR0 (Unpaid verification)\nCompleting this job allows the customer to verify you.`
                  : `${serviceName}\nFinal total: ${formatCurrency(finalPriceAmount)}${effectiveWaitFee > 0 ? `\nIncludes waiting: ${formatCurrency(effectiveWaitFee)}` : ''}`}
              </Text>
            </View>
          </View>
        </>
      ) : null}

      {renderCancelAction()}
    </>
  );

  return (
    <View style={styles.container}>
      <View style={styles.mapLayer}>
        {useGoogleNavigation ? (
          <HelperActiveNavigationMap
            controlBottomInset={routeMapBottomInset + 24}
            currentUserMarker={currentLocation ? {
              latitude: currentLocation.latitude,
              longitude: currentLocation.longitude,
              heading: navigationHeading ?? currentLocation.heading,
              initials: 'You',
            } : null}
            customerMarkers={customerMarkers}
            destinationTitle={activeJob?.customerName || 'Customer'}
            floatingBottomInset={routeMapBottomInset}
            navigationEnabled={shouldUseNavigationCamera}
            onMetricsChange={handleNavigationMetricsChange}
            routeCoordinates={routeCoordinates}
            routeError={routeError}
            routeView={shouldUseNavigationCamera ? 'navigation' : 'overview'}
            topInset={topInset}
          />
        ) : (
          <HelperMapPlaceholder
            mode="route"
            routeView={shouldUseNavigationCamera ? 'navigation' : 'overview'}
            currentUserMarker={currentLocation ? {
              latitude: currentLocation.latitude,
              longitude: currentLocation.longitude,
              heading: navigationHeading ?? currentLocation.heading,
              initials: 'You',
            } : null}
            customerMarkers={customerMarkers}
            routeCoordinates={routeCoordinates}
            routeError={routeError}
            floatingBottomInset={routeMapBottomInset}
            controlBottomInset={routeMapBottomInset + 24}
          />
        )}

        {!useGoogleNavigation && navigationHint ? (
          <View style={[styles.topChromeRow, { top: topInset + 30 }]}>
            <View style={styles.topDirectionCard}>
              <Ionicons color="#ffffff" name="return-up-forward-outline" size={30} />
              <View style={styles.topDirectionCopy}>
                {navigationHint.distance ? (
                  <Text style={styles.topDirectionDistance} numberOfLines={1}>
                    {formatDistanceValue(navigationHint.distance)}
                  </Text>
                ) : null}
                <Text style={styles.topDirectionText} numberOfLines={2}>
                  {navigationHint.instruction}
                </Text>
              </View>
            </View>
          </View>
        ) : null}
      </View>

      {isLandscape ? (
        <View style={[styles.sidePanel, { paddingBottom: bottomInset + 34, paddingTop: topInset + 40 }]}>
          <ScrollView showsVerticalScrollIndicator={false}>
            {renderContent({ expanded: true })}
          </ScrollView>
        </View>
      ) : (
        <Animated.View style={[styles.sheet, { bottom: bottomInset, height: sheetHeight }]} {...panResponder.panHandlers}>
          <ScrollView
            showsVerticalScrollIndicator={canScrollExpandedSheet}
            scrollEnabled={canScrollExpandedSheet}
            contentContainerStyle={[styles.sheetScrollContent, { paddingBottom: bottomInset + 34 }]}
            onScroll={({ nativeEvent }) => {
              scrollOffsetYRef.current = nativeEvent.contentOffset?.y || 0;
            }}
            scrollEventThrottle={16}
          >
            <View
              onLayout={({ nativeEvent }) => {
                const measuredHeight = Math.ceil(nativeEvent.layout.height);
                if (measuredHeight > 0 && measuredHeight !== sheetContentHeight) {
                  setSheetContentHeight(measuredHeight);
                }
              }}
            >
              {renderContent({ expanded: isExpanded })}
            </View>
          </ScrollView>
        </Animated.View>
      )}

      <Modal visible={showSafetyModal} transparent animationType="fade">
        <View style={styles.modalBg}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Safety guidelines</Text>
            <Text style={styles.modalText}>Keep your phone charged, verify the address, and report unsafe conditions immediately.</Text>
            <Text style={styles.modalText}>Use the route in-app or open the destination in your preferred maps app if needed.</Text>
            <Pressable style={styles.primaryAction} onPress={() => setShowSafetyModal(false)}>
              <Text style={styles.primaryActionText}>I understand</Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      <Modal visible={showCancelModal} transparent animationType="fade">
        <View style={styles.modalBg}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Cancel assignment</Text>
            <Text style={styles.modalText}>Please explain why you need to cancel this job.</Text>
            <TextInput
              style={styles.reasonInput}
              placeholder="Reason for canceling"
              placeholderTextColor={colors.muted}
              value={cancelReason}
              onChangeText={setCancelReason}
              multiline
            />
            <View style={styles.modalButtonRow}>
              <Pressable
                style={styles.secondaryAction}
                onPress={() => {
                  setShowCancelModal(false);
                  setCancelReason('');
                }}
              >
                <Text style={styles.secondaryActionText}>Keep job</Text>
              </Pressable>
              <Pressable style={[styles.primaryAction, styles.dangerAction]} onPress={handleCancelSubmit}>
                <Text style={styles.primaryActionText}>Confirm cancel</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      <Modal visible={showArrivalConfirmModal} transparent animationType="fade">
        <View style={styles.modalBg}>
          <View style={styles.modalCard}>
            <Ionicons name="warning-outline" size={48} color={colors.warning} />
            <Text style={styles.modalTitle}>Confirm arrival</Text>
            <Text style={styles.modalText}>
              GPS shows you are still more than {ARRIVAL_THRESHOLD_METERS} meters away. Mark this job as arrived anyway?
            </Text>
            <View style={styles.modalButtonRow}>
              <Pressable style={styles.secondaryAction} onPress={() => setShowArrivalConfirmModal(false)}>
                <Text style={styles.secondaryActionText}>Go back</Text>
              </Pressable>
              <Pressable
                style={styles.primaryAction}
                onPress={() => {
                  setShowArrivalConfirmModal(false);
                  handleStatusChange('arrived');
                }}
              >
                <Text style={styles.primaryActionText}>Mark arrived</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      <Modal visible={showCompletionModal} animationType="fade">
        <View style={[styles.ratingOverlay, { paddingTop: topInset + 28, paddingBottom: bottomInset + 28 }]}>
          <View style={styles.completionCard}>
            <View style={styles.completionHeader}>
              <Text style={styles.ratingTitle}>{isVerificationJob ? 'Complete verification job' : 'Job completed'}</Text>
              <Text style={styles.ratingCopy}>
                {isVerificationJob
                  ? 'Add proof photos before finishing this R0 verification job.'
                  : 'Add proof photos before billing is finalized.'}
              </Text>
            </View>

            <View style={styles.photoActions}>
              <Pressable style={styles.photoPickerAction} onPress={handleCaptureProofPhoto} disabled={uploadingProof || saving}>
                <Ionicons name="camera-outline" size={24} color={colors.brandDark} />
                <Text style={styles.photoPickerLabel}>Camera</Text>
              </Pressable>
              <Pressable style={styles.photoPickerAction} onPress={handlePickProofFromLibrary} disabled={uploadingProof || saving}>
                <Ionicons name="images-outline" size={24} color={colors.brandDark} />
                <Text style={styles.photoPickerLabel}>Gallery</Text>
              </Pressable>
            </View>

            <View style={styles.completionPreviewWrap}>
              {proofPhotos.length ? (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.completionPreviewList}>
                  {proofPhotos.map((photo) => (
                    <View key={photo.uri} style={styles.completionPhotoCard}>
                      <Image source={{ uri: photo.uri }} style={styles.completionPhotoPreview} />
                      <Pressable style={styles.completionPhotoRemove} onPress={() => removeProofPhoto(photo.uri)}>
                        <Ionicons color="#ffffff" name="close" size={14} />
                      </Pressable>
                    </View>
                  ))}
                </ScrollView>
              ) : (
                <View style={styles.completionEmptyProof}>
                  <Ionicons color={colors.muted} name="images-outline" size={24} />
                  <Text style={styles.completionEmptyProofText}>Capture or select at least one photo.</Text>
                </View>
              )}
            </View>

            {saving || uploadingProof ? (
              <ActivityIndicator color={colors.brand} size="large" style={{ marginVertical: 12 }} />
            ) : null}

            <View style={styles.modalButtonRow}>
              <Pressable
                style={[styles.primaryAction, styles.completionDoneAction, (!proofPhotos.length || uploadingProof || saving) && styles.disabledAction]}
                onPress={handleCompleteJob}
                disabled={!proofPhotos.length || uploadingProof || saving}
              >
                <Text style={styles.primaryActionText}>{uploadingProof || saving ? 'Finalizing...' : 'Done'}</Text>
              </Pressable>
            </View>

            {saveError ? <Text style={styles.errorText}>{saveError}</Text> : null}
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#ffffff',
  },
  mapLayer: {
    ...StyleSheet.absoluteFillObject,
  },
  recenterButton: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: 6,
    justifyContent: 'center',
    minWidth: 108,
    paddingHorizontal: 12,
  },
  recenterButtonText: {
    color: colors.text,
    fontSize: 12,
    fontWeight: '800',
  },
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(255,255,255,0.98)',
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: -4 },
    shadowOpacity: 0.12,
    shadowRadius: 12,
    elevation: 10,
  },
  sheetScrollContent: {
    paddingHorizontal: 20,
  },
  sidePanel: {
    position: 'absolute',
    right: 0,
    top: 0,
    bottom: 0,
    width: 380,
    backgroundColor: 'rgba(255,255,255,0.98)',
    borderLeftWidth: 1,
    borderLeftColor: colors.border,
    paddingHorizontal: 20,
  },
  sheetHandleWrap: {
    alignItems: 'center',
    paddingTop: 10,
    paddingBottom: 12,
  },
  sheetHandleButton: {
    width: '100%',
    alignItems: 'center',
    paddingVertical: 4,
  },
  sheetHandle: {
    width: 42,
    height: 5,
    borderRadius: 999,
    backgroundColor: '#cbd5e1',
  },
  metricsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flexWrap: 'wrap',
    justifyContent: 'flex-start',
  },
  metricChip: {
    alignSelf: 'flex-start',
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  metricValue: {
    fontSize: 11,
    fontWeight: '800',
    textAlign: 'center',
  },
  topChromeRow: {
    alignItems: 'center',
    justifyContent: 'center',
    left: 16,
    position: 'absolute',
    right: 16,
    zIndex: 8,
  },
  topDirectionCard: {
    alignItems: 'center',
    backgroundColor: 'rgba(0,0,0,0.92)',
    borderRadius: 22,
    flex: 1,
    flexDirection: 'row',
    gap: 12,
    justifyContent: 'flex-start',
    minHeight: 82,
    maxWidth: 420,
    paddingHorizontal: 18,
    paddingVertical: 14,
  },
  topDirectionCopy: {
    flex: 1,
    gap: 2,
  },
  topDirectionDistance: {
    color: '#ffffff',
    fontSize: 24,
    fontWeight: '900',
    lineHeight: 29,
  },
  topDirectionText: {
    color: '#ffffff',
    flex: 1,
    fontSize: 18,
    fontWeight: '800',
    lineHeight: 23,
  },
  sheetSubtitle: {
    marginTop: 12,
    fontSize: 13,
    lineHeight: 19,
    color: colors.muted,
  },
  statusBadge: {
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  statusBadgeText: {
    fontSize: 11,
    fontWeight: '800',
  },
  summaryCard: {
    marginTop: 16,
    borderRadius: 20,
    padding: 16,
  },
  summaryTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 12,
  },
  summaryMeta: {
    flex: 1,
  },
  serviceName: {
    fontSize: 17,
    fontWeight: '900',
    color: colors.text,
  },
  summaryCaption: {
    marginTop: 4,
    fontSize: 12,
    color: colors.muted,
  },
  priceText: {
    fontSize: 20,
    fontWeight: '900',
    color: colors.text,
  },
  summaryBottomRow: {
    flexDirection: 'row',
    gap: 8,
    flexWrap: 'wrap',
    marginTop: 12,
  },
  summaryPill: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.72)',
    color: colors.text,
    fontSize: 12,
    fontWeight: '700',
  },
  personCard: {
    marginTop: 16,
    backgroundColor: '#f8fafc',
    borderRadius: 18,
    padding: 14,
    borderWidth: 1,
    borderColor: colors.border,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  avatarWrap: {
    width: 52,
    height: 52,
    borderRadius: 26,
    overflow: 'hidden',
  },
  avatarImage: {
    width: '100%',
    height: '100%',
  },
  avatarFallback: {
    flex: 1,
    backgroundColor: colors.brandSoft,
    justifyContent: 'center',
    alignItems: 'center',
  },
  avatarInitials: {
    fontSize: 18,
    fontWeight: '900',
    color: colors.brandDark,
  },
  personMeta: {
    flex: 1,
  },
  personLabel: {
    fontSize: 11,
    fontWeight: '800',
    color: colors.muted,
    textTransform: 'uppercase',
  },
  personName: {
    marginTop: 4,
    fontSize: 16,
    fontWeight: '800',
    color: colors.text,
  },
  iconAction: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.brandSoft,
    justifyContent: 'center',
    alignItems: 'center',
  },
  actionGroup: {
    marginTop: 16,
    gap: 10,
  },
  primaryAction: {
    minHeight: 50,
    borderRadius: 16,
    backgroundColor: colors.brand,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 16,
  },
  primaryActionText: {
    color: '#ffffff',
    fontSize: 15,
    fontWeight: '800',
  },
  secondaryAction: {
    minHeight: 50,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: '#ffffff',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 16,
    flex: 1,
  },
  secondaryActionText: {
    color: colors.text,
    fontSize: 15,
    fontWeight: '800',
  },
  divider: {
    height: 1,
    backgroundColor: colors.border,
    marginVertical: 18,
  },
  sectionTitle: {
    fontSize: 14,
    fontWeight: '900',
    color: colors.text,
    marginBottom: 10,
  },
  addressCard: {
    backgroundColor: '#f8fafc',
    borderRadius: 18,
    padding: 14,
    borderWidth: 1,
    borderColor: colors.border,
  },
  addressBody: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
  },
  addressText: {
    flex: 1,
    fontSize: 14,
    lineHeight: 20,
    color: colors.text,
    fontWeight: '600',
  },
  addressActions: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 12,
  },
  smallAction: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    backgroundColor: colors.brandSoft,
  },
  smallActionText: {
    color: colors.brandDark,
    fontSize: 12,
    fontWeight: '800',
  },
  metaGrid: {
    marginTop: 14,
    gap: 10,
  },
  metaCard: {
    backgroundColor: '#ffffff',
    borderRadius: 18,
    padding: 14,
    borderWidth: 1,
    borderColor: colors.border,
  },
  metaLabel: {
    fontSize: 11,
    fontWeight: '800',
    color: colors.muted,
    textTransform: 'uppercase',
  },
  metaValue: {
    marginTop: 6,
    fontSize: 14,
    lineHeight: 20,
    color: colors.text,
    fontWeight: '600',
  },
  inlineFooterActions: {
    marginTop: 12,
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  footerActions: {
    marginTop: 18,
    alignItems: 'flex-end',
  },
  textSecondaryAction: {
    paddingVertical: 8,
  },
  textSecondaryActionLabel: {
    fontSize: 13,
    fontWeight: '800',
    color: colors.brandDark,
  },
  textDangerAction: {
    paddingVertical: 8,
  },
  textDangerActionLabel: {
    fontSize: 13,
    fontWeight: '800',
    color: colors.danger,
  },
  infoBanner: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 12,
    flexDirection: 'row',
    gap: 10,
    alignItems: 'flex-start',
  },
  infoBannerBody: {
    flex: 1,
  },
  infoBannerTitle: {
    fontSize: 13,
    fontWeight: '800',
    color: '#1e40af',
  },
  infoBannerText: {
    marginTop: 2,
    fontSize: 12,
    lineHeight: 18,
    color: '#2563eb',
  },
  infoBannerTitleDanger: {
    fontSize: 13,
    fontWeight: '800',
    color: '#991b1b',
  },
  infoBannerTextDanger: {
    marginTop: 2,
    fontSize: 12,
    lineHeight: 18,
    color: '#b91c1c',
  },
  graceBanner: {
    backgroundColor: '#eff6ff',
    borderColor: '#bfdbfe',
  },
  feeBanner: {
    backgroundColor: '#fef2f2',
    borderColor: '#fecaca',
  },
  ratingOverlay: {
    flex: 1,
    backgroundColor: '#ffffff',
    paddingHorizontal: 24,
    paddingTop: 28,
    paddingBottom: 28,
  },
  ratingCloseButton: {
    alignSelf: 'flex-end',
    alignItems: 'center',
    backgroundColor: '#f8fafc',
    borderRadius: 999,
    height: 42,
    justifyContent: 'center',
    marginBottom: 16,
    width: 42,
  },
  ratingCard: {
    flex: 1,
    justifyContent: 'center',
    gap: 16,
  },
  ratingTitle: {
    color: colors.text,
    fontSize: 24,
    fontWeight: '900',
    textAlign: 'center',
  },
  ratingCopy: {
    color: colors.muted,
    fontSize: 14,
    lineHeight: 20,
    textAlign: 'center',
  },
  completionCard: {
    flex: 1,
    gap: 18,
    justifyContent: 'center',
  },
  completionHeader: {
    alignItems: 'center',
    gap: 8,
  },
  completionPreviewWrap: {
    flex: 1,
    minHeight: 140,
    justifyContent: 'center',
  },
  completionPreviewList: {
    gap: 12,
    paddingVertical: 4,
  },
  completionPhotoCard: {
    borderRadius: 16,
    height: 120,
    overflow: 'hidden',
    position: 'relative',
    width: 120,
  },
  completionPhotoPreview: {
    height: '100%',
    width: '100%',
  },
  completionPhotoRemove: {
    alignItems: 'center',
    backgroundColor: 'rgba(0,0,0,0.65)',
    borderRadius: 999,
    height: 24,
    justifyContent: 'center',
    position: 'absolute',
    right: 8,
    top: 8,
    width: 24,
  },
  completionEmptyProof: {
    alignItems: 'center',
    borderColor: colors.border,
    borderRadius: 20,
    borderStyle: 'dashed',
    borderWidth: 1,
    gap: 8,
    justifyContent: 'center',
    minHeight: 140,
    padding: 20,
  },
  completionEmptyProofText: {
    color: colors.muted,
    fontSize: 13,
    textAlign: 'center',
  },
  modalBg: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  modalCard: {
    width: '100%',
    backgroundColor: '#ffffff',
    borderRadius: 22,
    padding: 24,
    gap: 14,
  },
  modalTitle: {
    fontSize: 20,
    fontWeight: '900',
    color: colors.text,
    textAlign: 'center',
  },
  modalText: {
    fontSize: 14,
    lineHeight: 20,
    color: colors.muted,
    textAlign: 'center',
  },
  reasonInput: {
    width: '100%',
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 14,
    padding: 12,
    minHeight: 92,
    textAlignVertical: 'top',
    fontSize: 14,
    color: colors.text,
  },
  modalButtonRow: {
    flexDirection: 'row',
    gap: 12,
    width: '100%',
  },
  completionDoneAction: {
    flex: 1,
  },
  dangerAction: {
    backgroundColor: colors.danger,
    flex: 1,
  },
  photoContainer: {
    position: 'relative',
    width: '100%',
    height: 190,
    borderRadius: 16,
    overflow: 'hidden',
  },
  photoPreview: {
    width: '100%',
    height: '100%',
    resizeMode: 'cover',
  },
  photoReset: {
    position: 'absolute',
    top: 8,
    right: 8,
    backgroundColor: '#ffffff',
    borderRadius: 12,
  },
  photoActions: {
    flexDirection: 'row',
    gap: 16,
    justifyContent: 'center',
  },
  photoPickerAction: {
    width: 100,
    height: 94,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.brandSoft,
    justifyContent: 'center',
    alignItems: 'center',
    gap: 6,
  },
  photoPickerLabel: {
    fontSize: 13,
    fontWeight: '800',
    color: colors.brandDark,
  },
  disabledAction: {
    opacity: 0.5,
  },
  errorText: {
    fontSize: 12,
    color: colors.danger,
    textAlign: 'center',
  },
  starRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 10,
  },
  emptyContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
    backgroundColor: '#ffffff',
  },
  emptyTitle: {
    fontSize: 22,
    fontWeight: '900',
    color: colors.text,
    marginTop: 16,
  },
  emptyCopy: {
    fontSize: 14,
    color: colors.muted,
    textAlign: 'center',
    marginTop: 8,
    marginBottom: 24,
  },
});
