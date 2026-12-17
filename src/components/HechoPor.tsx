import React from 'react';

// Firma del sistema: se muestra al pie de cada pantalla.
export const HECHO_POR_EMAIL = 'msgsolucionesdigitales@gmail.com';
export const HECHO_POR_NOMBRE = 'MSG soluciones digitales';
export const HECHO_POR_URL = `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(HECHO_POR_EMAIL)}`;
export const HECHO_POR_TEXTO = `Hecho por: ${HECHO_POR_EMAIL} - ${HECHO_POR_NOMBRE}`;

export const HechoPor: React.FC<{ className?: string; linkClassName?: string }> = ({ className, linkClassName }) => (
  <p className={className}>
    Hecho por:{' '}
    <a href={HECHO_POR_URL} target="_blank" rel="noopener noreferrer" className={linkClassName}>
      {HECHO_POR_EMAIL}
    </a>{' '}
    - {HECHO_POR_NOMBRE}
  </p>
);
