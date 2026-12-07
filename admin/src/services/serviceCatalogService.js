import { deleteObject, ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import { getAdminQuestionPreset } from '../constants/serviceQuestionPresets';
import { getFirebaseClients } from '../firebase/config';
import { reconcileOpenServiceRequests } from './requestReconciliationService';

function slugify(value = '') {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

export function normalizeKitList(value = [], maxItems = 20) {
  const source = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/[\n,;]+/)
      : [];
  const seen = new Set();
  const items = [];
  for (const entry of source) {
    const clean = String(entry || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    const key = clean.toLowerCase();
    if (!clean || seen.has(key)) continue;
    seen.add(key);
    items.push(clean);
    if (items.length >= maxItems) break;
  }
  return items;
}

function normalizeImage(image) {
  if (!image) return null;
  if (typeof image === 'string') {
    const uri = String(image || '').trim();
    return uri ? { id: `img_${slugify(uri).slice(0, 24)}`, uri, objectPath: '', uploadedAt: null } : null;
  }

  const uri = String(image.uri || image.downloadUrl || '').trim();
  if (!uri) return null;

  return {
    id: String(image.id || `img_${Math.random().toString(36).slice(2, 10)}`),
    uri,
    objectPath: String(image.objectPath || '').trim(),
    uploadedAt: image.uploadedAt || null,
  };
}

function dedupeImages(images = []) {
  const seen = new Set();
  return (Array.isArray(images) ? images : [])
    .map(normalizeImage)
    .filter((image) => {
      if (!image) return false;
      const key = String(image.objectPath || image.uri || image.id || '').trim();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

export function normalizeServiceCatalogEntry(entry = {}, fallback = null) {
  const fallbackItem = fallback || null;
  const serviceId = String(entry.id || entry.serviceId || fallbackItem?.id || '').trim();
  if (!serviceId) return null;
  const presetQuestionnaire = getAdminQuestionPreset({
    serviceId,
    categoryId: String(entry.categoryId || fallbackItem?.categoryId || '').trim(),
  });

  const normalizeQuestion = (q = {}, idx = 0) => {
    const depQ = String(q.dependencyRule?.dependsOnQuestionId || q.dependsOn?.questionId || '').trim();
    const depVals = [...new Set([
      ...(Array.isArray(q.dependencyRule?.dependsOnOptionValues) ? q.dependencyRule.dependsOnOptionValues : []),
      ...(Array.isArray(q.dependsOn?.optionValues) ? q.dependsOn.optionValues : []),
      q.dependencyRule?.dependsOnOptionValue || q.dependsOn?.optionValue || '',
    ].map((val) => String(val || '').trim()).filter(Boolean))];
    return {
      ...q,
      id: String(q.id || `question_${idx + 1}`).trim(),
      type: depQ && depVals.length > 0
        ? 'dependent'
        : (String(q.type || 'option-specific').trim().toLowerCase() === 'standard' ? 'standard' : 'option-specific'),
      dependencyRule: depQ && depVals.length > 0
        ? {
            dependsOnQuestionId: depQ,
            dependsOnOptionValue: depVals[0],
            dependsOnOptionValues: depVals,
          }
        : null,
      options: Array.isArray(q.options)
        ? q.options.map((opt) => (
          typeof opt === 'string'
            ? opt
            : {
                ...opt,
                imageUrl: String(opt?.imageUrl || opt?.imageUri || '').trim(),
                feedTitle: String(opt?.feedTitle || '').trim(),
                feedDescription: String(opt?.feedDescription || '').trim(),
                requiredTools: normalizeKitList(opt?.requiredTools),
                requiredConsumables: normalizeKitList(opt?.requiredConsumables),
              }
        ))
        : [],
    };
  };

  const normalizedRequired = (Array.isArray(entry.questionnaire?.required) ? entry.questionnaire.required : entry.requiredQuestions || presetQuestionnaire.required || [])
    .map((q, idx) => normalizeQuestion(q, idx));

  const normalizedOptional = (Array.isArray(entry.questionnaire?.optional) ? entry.questionnaire.optional : entry.optionalQuestions || presetQuestionnaire.optional || [])
    .map((q, idx) => normalizeQuestion(q, idx));

  return {
    id: serviceId,
    categoryId: String(entry.categoryId || fallbackItem?.categoryId || '').trim(),
    categoryName: String(entry.categoryName || fallbackItem?.categoryName || '').trim(),
    label: String(entry.label || entry.serviceName || fallbackItem?.label || fallbackItem?.serviceName || serviceId).trim(),
    promptLabel: String(entry.promptLabel || entry.label || fallbackItem?.promptLabel || fallbackItem?.label || serviceId).trim(),
    description: String(entry.description || fallbackItem?.description || '').trim(),
    type: String(entry.type || fallbackItem?.type || 'service').trim().toLowerCase(),
    persisted: entry.persisted === true,
    active: entry.active !== false,
    approved: entry.approved !== false,
    pricing: entry.pricing && typeof entry.pricing === 'object' ? { ...entry.pricing } : {},
    options: (Array.isArray(entry.options) ? entry.options : (fallbackItem?.options || [])).map((opt, i) => ({
      draftKey: String(opt.draftKey || opt.id || `option_${i + 1}`).trim(),
      id: String(opt.id || slugify(opt.title || opt.label || `option_${i + 1}`)).trim(),
      title: String(opt.title || opt.label || '').trim(),
      description: String(opt.description || '').trim(),
      feedTitle: String(opt.feedTitle || '').trim(),
      feedDescription: String(opt.feedDescription || '').trim(),
      requiredTools: normalizeKitList(opt.requiredTools),
      requiredConsumables: normalizeKitList(opt.requiredConsumables),
      imageUrl: String(opt.imageUrl || '').trim(),
      price: Number(opt.price ?? opt.priceAdder ?? 0),
      selectedQuestionIds: (Array.isArray(opt.selectedQuestionIds) ? opt.selectedQuestionIds : []).map(id => String(id).trim()).filter(Boolean),
      requiresNoOptionSpecificQuestions: Boolean(opt.requiresNoOptionSpecificQuestions),
      autoApproveOptionIds: [...new Set(
        (Array.isArray(opt.autoApproveOptionIds) ? opt.autoApproveOptionIds : [])
          .map((id) => String(id || '').trim().toLowerCase())
          .filter(Boolean),
      )],
    })),
    requiredTools: normalizeKitList(entry.requiredTools ?? fallbackItem?.requiredTools),
    requiredConsumables: normalizeKitList(entry.requiredConsumables ?? fallbackItem?.requiredConsumables),
    includedServiceIds: (Array.isArray(entry.includedServiceIds) ? entry.includedServiceIds : [])
      .map((item) => String(item || '').trim().toLowerCase())
      .filter(Boolean),
    questionnaire: {
      required: normalizedRequired,
      optional: normalizedOptional,
    },
    requiresPortfolioSelection: Boolean(entry.requiresPortfolioSelection ?? fallbackItem?.requiresPortfolioSelection),
    optionApplicationMode: entry.optionApplicationMode === 'unified'
      ? 'unified'
      : (fallbackItem?.optionApplicationMode === 'unified' && !entry.optionApplicationMode ? 'unified' : 'per_option'),
    inheritBundleImages: entry.inheritBundleImages !== false,
    cardPaymentEnabled: entry.cardPaymentEnabled !== undefined
      ? entry.cardPaymentEnabled !== false
      : fallbackItem?.cardPaymentEnabled !== false,
    createdAt: entry.createdAt || null,
    updatedAt: entry.updatedAt || null,
    createdBy: String(entry.createdBy || '').trim(),
    images: (Array.isArray(entry.images) ? entry.images : [])
      .map(normalizeImage)
      .filter(Boolean),
  };
}

export function buildServiceCatalogView(entries = []) {
  return (Array.isArray(entries) ? entries : [])
    .map((entry) => normalizeServiceCatalogEntry(entry))
    .filter(Boolean)
    .sort((left, right) => {
      const categoryCompare = String(left.categoryName || '').localeCompare(String(right.categoryName || ''));
      if (categoryCompare !== 0) return categoryCompare;
      return String(left.label || '').localeCompare(String(right.label || ''));
    });
}

export async function subscribeToServiceCatalog(callback, onError) {
  const clients = await getFirebaseClients();
  if (!clients) {
    callback(buildServiceCatalogView([]));
    return () => {};
  }

  const { db, firestoreModule } = clients;
  const { collection, onSnapshot, query } = firestoreModule;
  const refQuery = query(collection(db, 'serviceCatalog'));

  return onSnapshot(
    refQuery,
    (snapshot) => {
      const entries = snapshot.docs.map((docSnap) => normalizeServiceCatalogEntry({ id: docSnap.id, ...docSnap.data(), persisted: true }));
      callback(buildServiceCatalogView(entries));
    },
    onError,
  );
}

export async function getServiceCatalogEntry(serviceId) {
  const clients = await getFirebaseClients();
  if (!clients || !serviceId) return null;

  const { db, firestoreModule } = clients;
  const { doc, getDoc } = firestoreModule;
  const snapshot = await getDoc(doc(db, 'serviceCatalog', serviceId));
  return snapshot.exists() ? normalizeServiceCatalogEntry({ id: snapshot.id, ...snapshot.data(), persisted: true }) : null;
}

export async function saveServiceCatalogEntry(serviceId, updates = {}) {
  const clients = await getFirebaseClients();
  if (!clients || !serviceId) {
    throw new Error('Firebase is not configured for the admin app.');
  }

  const { db, firestoreModule } = clients;
  const { doc, getDoc, serverTimestamp, setDoc } = firestoreModule;
  const normalizedId = String(serviceId || '').trim();
  const refDoc = doc(db, 'serviceCatalog', normalizedId);
  const existing = await getDoc(refDoc);
  const current = existing.exists() ? existing.data() : {};
  const mergedImages = updates.images ? dedupeImages([...(Array.isArray(current.images) ? current.images : []), ...updates.images]) : current.images;

  await setDoc(refDoc, {
    ...current,
    ...updates,
    id: normalizedId,
    images: mergedImages,
    persisted: true,
    updatedAt: serverTimestamp(),
    createdAt: current.createdAt || serverTimestamp(),
  }, { merge: true });

  await reconcileOpenServiceRequests({
    reason: 'admin_service_catalog_saved',
    touchedServiceIds: [normalizedId, String(updates.categoryId || current.categoryId || '').trim()],
  }).catch(() => null);

  const saved = await getDoc(refDoc);
  return saved.exists() ? normalizeServiceCatalogEntry({ id: saved.id, ...saved.data(), persisted: true }) : null;
}

export async function uploadServiceCatalogImages({ serviceId, files = [] }) {
  const clients = await getFirebaseClients();
  if (!clients || !serviceId || !Array.isArray(files) || !files.length) {
    return [];
  }

  const { storage } = clients;
  const uploads = [];

  for (const file of files.slice(0, 10)) {
    if (!file) continue;
    const safeName = String(file.name || `service_${Date.now()}.jpg`).replace(/[^a-zA-Z0-9._-]/g, '_');
    const objectPath = `service-catalog/${serviceId}/${Date.now()}-${safeName}`;
    const storageRef = ref(storage, objectPath);
    await uploadBytes(storageRef, file, {
      contentType: file.type || 'image/jpeg',
      cacheControl: 'public,max-age=3600',
    });
    uploads.push({
      id: `img_${Math.random().toString(36).slice(2, 10)}`,
      uri: await getDownloadURL(storageRef),
      objectPath,
      uploadedAt: new Date().toISOString(),
    });
  }

  return uploads;
}

export async function uploadSharedServiceCatalogImages({ assignments = [], servicesById = {} }) {
  const clients = await getFirebaseClients();
  if (!clients || !Array.isArray(assignments) || !assignments.length) {
    return [];
  }

  const { db, storage, firestoreModule } = clients;
  const { doc, getDoc, serverTimestamp, setDoc } = firestoreModule;
  const results = [];

  for (const assignment of assignments) {
    const file = assignment?.file;
    const serviceIds = [...new Set((Array.isArray(assignment?.serviceIds) ? assignment.serviceIds : []).map((item) => String(item || '').trim()).filter(Boolean))];
    if (!file || !serviceIds.length) continue;

    const safeName = String(file.name || `service_${Date.now()}.jpg`).replace(/[^a-zA-Z0-9._-]/g, '_');
    const objectPath = `service-catalog/shared/${Date.now()}-${safeName}`;
    const storageRef = ref(storage, objectPath);

    await uploadBytes(storageRef, file, {
      contentType: file.type || 'image/jpeg',
      cacheControl: 'public,max-age=3600',
    });

    const image = {
      id: `img_${Math.random().toString(36).slice(2, 10)}`,
      uri: await getDownloadURL(storageRef),
      objectPath,
      uploadedAt: new Date().toISOString(),
    };

    for (const serviceId of serviceIds) {
      const serviceMeta = servicesById?.[serviceId] || {};
      const refDoc = doc(db, 'serviceCatalog', serviceId);
      const existing = await getDoc(refDoc);
      const current = existing.exists() ? existing.data() : {};

      await setDoc(refDoc, {
        ...current,
        id: serviceId,
        categoryId: String(current.categoryId || serviceMeta.categoryId || '').trim(),
        categoryName: String(current.categoryName || serviceMeta.categoryName || '').trim(),
        label: String(current.label || current.serviceName || serviceMeta.label || serviceMeta.serviceName || serviceId).trim(),
        promptLabel: String(
          current.promptLabel
          || current.label
          || serviceMeta.promptLabel
          || serviceMeta.label
          || serviceMeta.serviceName
          || serviceId
        ).trim(),
        description: String(current.description || serviceMeta.description || '').trim(),
        type: String(current.type || serviceMeta.type || 'service').trim().toLowerCase(),
        active: current.active !== false,
        approved: current.approved !== false,
        persisted: true,
        images: dedupeImages([...(Array.isArray(current.images) ? current.images : []), image]),
        updatedAt: serverTimestamp(),
        createdAt: current.createdAt || serverTimestamp(),
      }, { merge: true });
    }

    results.push({
      image,
      serviceIds,
    });
  }

  return results;
}

export async function deleteServiceCatalogImage(objectPath = '') {
  const normalizedPath = String(objectPath || '').trim();
  if (!normalizedPath) return;

  const clients = await getFirebaseClients();
  if (!clients) return;

  const { storage } = clients;
  try {
    await deleteObject(ref(storage, normalizedPath));
  } catch (error) {
    if (String(error?.code || '').toLowerCase() === 'storage/object-not-found') {
      return;
    }
    throw error;
  }
}

export async function deleteServiceCatalogEntry(serviceId) {
  const clients = await getFirebaseClients();
  const normalizedId = String(serviceId || '').trim();
  if (!clients || !normalizedId) {
    throw new Error('Firebase is not configured for the admin app.');
  }

  const { db, firestoreModule } = clients;
  const {
    collection,
    deleteDoc,
    doc,
    getDoc,
    getDocs,
    query,
    serverTimestamp,
    updateDoc,
    where,
  } = firestoreModule;

  const refDoc = doc(db, 'serviceCatalog', normalizedId);
  const existing = await getDoc(refDoc);
  if (!existing.exists()) {
    return { deleted: false, serviceId: normalizedId };
  }

  const current = existing.data() || {};
  const categoryId = String(current.categoryId || '').trim();
  const servicePrefix = `service-catalog/${normalizedId}/`;

  await deleteDoc(refDoc);

  // Remove deleted serviceId from any bundles referencing it.
  try {
    const bundleQuery = query(
      collection(db, 'serviceCatalog'),
      where('includedServiceIds', 'array-contains', normalizedId),
    );
    const bundleSnap = await getDocs(bundleQuery);
    await Promise.all(bundleSnap.docs.map(async (bundleDoc) => {
      const bundleData = bundleDoc.data() || {};
      const nextIncluded = (Array.isArray(bundleData.includedServiceIds) ? bundleData.includedServiceIds : [])
        .map((item) => String(item || '').trim())
        .filter((item) => item && item !== normalizedId);
      await updateDoc(bundleDoc.ref, {
        includedServiceIds: nextIncluded,
        updatedAt: serverTimestamp(),
      });
    }));
  } catch (_error) {
    // Non-fatal bundle reference cleanup.
  }

  // Best-effort cleanup of images stored specifically under this service folder.
  const images = Array.isArray(current.images) ? current.images : [];
  await Promise.all(
    images
      .map((img) => String(img?.objectPath || '').trim())
      .filter((objectPath) => objectPath.startsWith(servicePrefix))
      .map((objectPath) => deleteServiceCatalogImage(objectPath).catch(() => null)),
  );

  await reconcileOpenServiceRequests({
    reason: 'admin_service_catalog_deleted',
    touchedServiceIds: [normalizedId, categoryId].filter(Boolean),
  }).catch(() => null);

  return { deleted: true, serviceId: normalizedId };
}

