import React, { useState } from 'react';
import { User } from 'lucide-react';

interface StudentAvatarProps {
  src: string;
  name: string;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

const SIZE_CLASSES = {
  sm: 'h-8 w-8',
  md: 'h-10 w-10',
  lg: 'h-14 w-14',
};

export const StudentAvatar: React.FC<StudentAvatarProps> = ({
  src,
  name,
  size = 'md',
  className = '',
}) => {
  const [failed, setFailed] = useState(false);
  const sizeCls = SIZE_CLASSES[size];

  if (!src || failed) {
    return (
      <div
        className={`${sizeCls} ${className} flex shrink-0 items-center justify-center rounded-full border border-slate-200 bg-slate-100 text-slate-500`}
        aria-label={name}
      >
        <User className="h-4 w-4" aria-hidden="true" />
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={name}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={`${sizeCls} ${className} shrink-0 rounded-full border border-slate-200 bg-slate-100 object-cover`}
    />
  );
};
