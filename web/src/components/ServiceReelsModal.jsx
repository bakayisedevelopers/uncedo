import ServiceReelsView from './ServiceReelsView';

export default function ServiceReelsModal({
  items = [],
  initialItemId = '',
  likedIds = new Set(),
  statusBanner = '',
  onDismissStatusBanner,
  onToggleLike,
  onImageError,
  onActiveItemChange,
  onServiceUnavailable,
  onClose,
}) {
  return (
    <ServiceReelsView
      mode="modal"
      items={items}
      allItems={items}
      initialItemId={initialItemId}
      likedIds={likedIds}
      statusBanner={statusBanner}
      onDismissStatusBanner={onDismissStatusBanner}
      onToggleLike={onToggleLike}
      onImageError={onImageError}
      onActiveItemChange={onActiveItemChange}
      onServiceUnavailable={onServiceUnavailable}
      onClose={onClose}
    />
  );
}
