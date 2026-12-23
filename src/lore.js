// Restos de los Hondos, el pueblo que excavó el pozo. Tres por zona, en el orden en que se cuentan.
export const RELICS = [
  { zone: 0, name: 'Farol de barro', text: 'Aún huele a aceite. Alguien bajó por aquí mucho antes que la mina.' },
  { zone: 0, name: 'Cuenco con marcas', text: 'Una raya por cada día. Los Hondos solo bajaban una vez entre sol y sol.' },
  { zone: 0, name: 'Muñeca de trapo', text: 'También bajaron los niños. No venían a trabajar: venían a quedarse.' },

  { zone: 1, name: 'Collar de amonites', text: 'Creían que la piedra recordaba. Le contaban sus nombres para no perderlos.' },
  { zone: 1, name: 'Tablilla del aliento', text: '«El pozo respira una vez al día. Baja cuando tome aire. Sal antes de que lo suelte.»' },
  { zone: 1, name: 'Mapa sin fondo', text: 'Dibuja cada galería hasta aquí. Debajo, la misma palabra repetida: «más».' },

  { zone: 2, name: 'Máscara de hueso', text: 'La llevaban para que lo de abajo los tomara por muertos.' },
  { zone: 2, name: 'Campana sin badajo', text: 'Se lo quitaron ellos. Algo respondía cada vez que sonaba.' },
  { zone: 2, name: 'Llave de costilla', text: 'No abre nada. La inscripción dice: «Para cerrar desde dentro».' },

  { zone: 3, name: 'Ojo de obsidiana', text: 'Pulido por miles de manos. Si lo miras mucho rato, parpadeas tú.' },
  { zone: 3, name: 'Última carta', text: '«No cavamos para encontrarlo. Cavamos para que tuviera sitio y no subiera.»' },
  { zone: 3, name: 'Corona hundida', text: 'La reina bajó la última y selló la puerta. Nadie dejó escrito que saliera.' },

  { zone: 4, name: 'Sello partido', text: 'Se rompió hace poco. Por el lado de arriba, y con un pico.' },
  { zone: 4, name: 'Corazón de brasa', text: 'Late una vez al día. Ahora sabes qué respira.' },
  { zone: 4, name: 'Casco de minero', text: 'Es de tu talla. Por dentro lleva grabado tu nombre, y muchas rayas.' },
];

// Al sellar la puerta, una frase tras otra.
export const ENDING = [
  'Encajas el sello. El corazón da un último latido y el pozo contiene el aliento.',
  'Desde el otro lado llaman tres veces. Después, nada.',
  'Arriba está amaneciendo. Te quitas el casco y grabas una raya más.',
];

// Antes de empezar otra vuelta.
export const NEW_ROUND = 'El pozo volverá a respirar. Siempre lo hace.';
