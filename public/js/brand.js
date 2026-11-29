// Identidad del local. Único lugar para cambiar el nombre provisional y los colores de marca.
// Lo usan la interfaz, el servidor (nombre por defecto y manifiesto) y la imagen del resumen.
//
// - `name`: nombre por defecto. La administradora lo puede cambiar desde ⋮ → Datos del local
//   (ese valor guardado en la base tiene prioridad).
// - Los colores deben coincidir con las variables de public/css/app.css.
export const BRAND = {
  name: 'Pool Club',
  appName: 'Cuentas',
  colors: {
    cream: '#F5F0E6',
    paper: '#FFFAF2',
    green: '#173D30',
    bordo: '#751C32',
    gold: '#A78138',
  },
};
