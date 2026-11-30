export default function UncedoLogo({
  variant = 'white',
  alt = 'Uncedo',
  className = 'h-7 w-auto',
}) {
  const src = variant === 'white'
    ? '/uncedo-logo-white.png'
    : '/assets/aistudio/IMG_0926_8f427254.jpeg';
  const defaultClasses = variant === 'white'
    ? 'object-contain select-none'
    : 'object-contain mix-blend-multiply select-none';

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      className={`${defaultClasses} ${className}`.trim()}
    />
  );
}
