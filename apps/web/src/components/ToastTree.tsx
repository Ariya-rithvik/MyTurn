const bulbs = [
  [70, 69], [50, 93], [85, 115], [80, 84], [42, 136], [90, 150],
  [70, 126], [56, 109], [95, 99], [59, 76], [103, 135], [75, 154],
  [75, 103], [55, 151], [34, 119], [86, 132], [69, 88], [109, 152],
  [60, 134], [65, 54], [48, 117], [31, 152], [98, 119], [82, 64],
];

export function ToastTree({ lights }: { lights: number }) {
  if (!lights) return null;
  return (
    <svg className="toast-tree" viewBox="0 0 140 184" role="img"
      aria-label={`Christmas tree lit by ${lights} ${lights === 1 ? 'guest' : 'guests'}`}>
      <ellipse cx="70" cy="171" rx="63" ry="6" fill="#d9f0fb" opacity=".4"/>
      <path d="M61 151h18v21H61z" fill="#ac6f45"/>
      <path fill="#164b43" stroke="#4b8879" strokeWidth="2" d="M70 46Q38 133 5 156Q70 178 135 156Q102 133 70 46"/>
      <path fill="#21695b" d="M70 34Q42 96 17 121Q70 144 123 121Q98 96 70 34"/>
      <path fill="#328472" d="M70 27Q54 67 31 86Q70 103 109 86Q86 67 70 27"/>
      <path fill="none" stroke="#cde5eb" strokeWidth="4" strokeLinecap="round"
        d="M31 86Q50 66 57 54M17 121Q29 109 40 92M6 156Q22 142 31 128M103 129L127 155"/>
      <path fill="none" stroke="#e6bc70" strokeWidth="1.5"
        d="M46 72Q74 75 103 105Q61 110 28 136Q78 131 121 155"/>
      <path className="tree-light" fill="#ffd06c" stroke="#fff2c2" strokeWidth="2"
        d="M70 4L76 18L91 20L80 31L82 46L70 39L57 46L60 31L49 20L64 18Z"/>
      {bulbs.slice(0,lights).map(([cx,cy],i) => (
        <circle key={i} className="tree-light" cx={cx} cy={cy} r="4.5" fill={['#ffdc75','#ff8c78','#9bf4e4'][i%3]} />
      ))}
    </svg>
  );
}
