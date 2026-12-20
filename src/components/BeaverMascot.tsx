import React, { useState } from "react";
import mascotLogoImg from "../assets/images/beaver_mascot_logo_1797380612618.jpg";
import mascotCollectorImg from "../assets/images/beaver_mascot_collector_1797380614379.jpg";

interface BeaverMascotProps {
  variant?: "logo" | "collector";
  className?: string;
  alt?: string;
}

export const BeaverMascot: React.FC<BeaverMascotProps> = ({
  variant = "logo",
  className = "w-9 h-9",
  alt = "Mascota castor de MrSheetsCollector",
}) => {
  const [failed, setFailed] = useState(false);
  const src = variant === "collector" ? mascotCollectorImg : mascotLogoImg;

  if (failed) {
    return (
      <div
        className={`${className} rounded-xl bg-amber-50 border border-stone-200 flex items-center justify-center shrink-0`}
        aria-label={alt}
      >
        <svg
          viewBox="0 0 64 64"
          className="w-4/5 h-4/5"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          aria-hidden="true"
        >
          <circle cx="18" cy="18" r="6" fill="#8B5A2B" />
          <circle cx="46" cy="18" r="6" fill="#8B5A2B" />
          <ellipse cx="32" cy="34" rx="20" ry="18" fill="#A46B38" />
          <ellipse cx="32" cy="40" rx="12" ry="9" fill="#EBD5B8" />
          <circle cx="24" cy="29" r="5" stroke="#3B2314" strokeWidth="2.5" fill="#FFFDF9" />
          <circle cx="40" cy="29" r="5" stroke="#3B2314" strokeWidth="2.5" fill="#FFFDF9" />
          <line x1="29" y1="29" x2="35" y2="29" stroke="#3B2314" strokeWidth="2.5" />
          <circle cx="24" cy="29" r="2" fill="#23140B" />
          <circle cx="40" cy="29" r="2" fill="#23140B" />
          <ellipse cx="32" cy="35" rx="4" ry="3" fill="#4A2B18" />
          <rect x="28" y="40" width="3.5" height="6" rx="1" fill="#FFFFFF" stroke="#4A2B18" strokeWidth="1.2" />
          <rect x="32.5" y="40" width="3.5" height="6" rx="1" fill="#FFFFFF" stroke="#4A2B18" strokeWidth="1.2" />
          <rect x="20" y="49" width="24" height="10" rx="2" fill="#059669" />
          <line x1="24" y1="53" x2="40" y2="53" stroke="#ECFDF5" strokeWidth="1.6" />
          <line x1="24" y1="56" x2="36" y2="56" stroke="#A7F3D0" strokeWidth="1.6" />
        </svg>
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={`${className} object-cover shrink-0`}
    />
  );
};
