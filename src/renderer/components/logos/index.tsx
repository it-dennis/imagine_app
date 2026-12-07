import React from 'react'
import logo from '../../../../images/imagine_logo_Version1.png'

/** The Imagine logo with its tagline. The picture has its own dark background, so it also works on the light theme. */
export const Logo: React.FC<{ width: number }> = ({ width }) => (
  <img
    className="im-logo"
    src={logo}
    alt="Imagine - Retro Image-Builder, CBM-BASIC IDE"
    draggable={false}
    style={{ width, maxWidth: '100%', height: 'auto', aspectRatio: '4 / 1', borderRadius: 'var(--im-s-3)' }}
  />
)
