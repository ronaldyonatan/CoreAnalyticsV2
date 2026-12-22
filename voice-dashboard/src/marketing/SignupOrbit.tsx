// An independent illustration keeps the preview outside the authenticated Lobby.
export default function SignupOrbit({ launched }: { launched: boolean }) {
  return <svg className="signup-orbit" viewBox="0 0 600 440" aria-hidden="true" data-launched={launched}>
    <defs>
      <radialGradient id="su-halo">
        <stop stopColor="#16eaff" stopOpacity=".72"/><stop offset=".5" stopColor="#008cff" stopOpacity=".29"/>
        <stop offset="1" stopColor="#004fa3" stopOpacity="0"/>
      </radialGradient>
      <radialGradient id="su-ocean" cx=".23" cy=".12" r=".94">
        <stop stopColor="#99ffff"/><stop offset=".19" stopColor="#13cefb"/>
        <stop offset=".47" stopColor="#0066c9"/><stop offset=".77" stopColor="#042358"/><stop offset="1" stopColor="#020821"/>
      </radialGradient>
      <radialGradient id="su-shade" cx=".7" cy=".77" r=".78">
        <stop stopColor="#010719" stopOpacity=".97"/><stop offset=".56" stopColor="#031642" stopOpacity=".69"/>
        <stop offset=".95" stopColor="#0aadf7" stopOpacity="0"/><stop offset="1" stopColor="#e6ffff" stopOpacity=".45"/>
      </radialGradient>
      <linearGradient id="su-atmosphere" x1="0" y1=".1" x2=".7" y2="1">
        <stop stopColor="white"/><stop offset=".3" stopColor="#48faff"/><stop offset=".73" stopColor="#2574fd" stopOpacity=".15"/><stop offset="1" stopColor="#408fff" stopOpacity=".7"/>
      </linearGradient>
      <linearGradient id="su-track">
        <stop stopColor="#5acfff" stopOpacity=".16"/><stop offset=".43" stopColor="#6aeaff"/>
        <stop offset=".8" stopColor="#42ccff" stopOpacity=".58"/><stop offset="1" stopColor="#57deff" stopOpacity=".15"/>
      </linearGradient>
      <radialGradient id="su-light"><stop stopColor="#eeffff"/><stop offset=".16" stopColor="#6ffcff" stopOpacity=".9"/><stop offset="1" stopColor="#00bafa" stopOpacity="0"/></radialGradient>
      <filter id="su-clouds" x="0" y="0" width="100%" height="100%">
        <feTurbulence type="fractalNoise" baseFrequency=".022 .052" numOctaves="5" seed="18"/>
        <feColorMatrix values="0 0 0 0 .4 0 0 0 0 .88 0 0 0 0 1 3 0 0 0 -1.28"/>
      </filter>
      <clipPath id="su-ball"><circle cx="300" cy="220" r="128"/></clipPath>
      <pattern id="su-grid" width="5" height="5" patternUnits="userSpaceOnUse"><circle r=".8" cx="2" cy="2" fill="#93efff"/></pattern>
    </defs>
    <ellipse cx="270" cy="198" rx="296" ry="253" fill="url(#su-halo)"/>
    <g fill="none" stroke="#66dafa" strokeWidth=".7">
      <circle cx="300" cy="220" r="201" opacity=".16"/>
      <circle cx="300" cy="220" r="191" opacity=".46" strokeDasharray="1 8"/>
      <circle cx="300" cy="220" r="154" opacity=".23"/>
      <ellipse cx="300" cy="220" rx="234" ry="112" opacity=".35" transform="rotate(30 300 220)"/>
      <g transform="rotate(-19 300 220)" stroke="url(#su-track)">
        <ellipse cx="300" cy="220" rx="284" ry="77"/>
        <ellipse cx="300" cy="220" rx="256" ry="60" strokeDasharray="3 5"/>
      </g>
    </g>
    <g className="su-sphere">
      <circle cx="300" cy="220" r="128" fill="url(#su-ocean)"/>
      <g clipPath="url(#su-ball)">
        <g transform="rotate(-20 300 220)">
          <rect x="140" y="60" width="320" height="320" filter="url(#su-clouds)" opacity=".52"/>
          <rect x="140" y="60" width="320" height="320" fill="url(#su-grid)" opacity=".45"/>
        </g>
        <circle cx="300" cy="220" r="128" fill="url(#su-shade)"/>
      </g>
      <circle cx="300" cy="220" r="128" fill="none" stroke="url(#su-atmosphere)" strokeWidth="2"/>
      <ellipse cx="227" cy="115" rx="95" ry="24" fill="url(#su-light)" opacity=".68" transform="rotate(-34 227 115)"/>
    </g>
    <g transform="rotate(-19 300 220)" fill="none" stroke="url(#su-track)">
      <path d="M16 220a284 77 0 0 0 568 0" strokeWidth="1.4"/>
      <path d="M44 220a256 60 0 0 0 512 0" strokeDasharray="3 5"/>
    </g>
    {[[108,200],[408,50],[476,318],[234,326],[506,199],[144,96]].map(([x,y],i)=>
      <g key={x} transform={`translate(${x} ${y})`}>
        <circle r={i===3?20:13} fill="url(#su-light)"/><circle r={i===3?3.6:2.5} fill="white"/>
        {i%2===0&&<circle r="8" fill="none" stroke="#6ddffa" opacity=".5"/>}
      </g>)}
    <g className="su-moon"><circle cx="477" cy="125" r="17" fill="url(#su-ocean)" stroke="url(#su-atmosphere)"/></g>
  </svg>
}
