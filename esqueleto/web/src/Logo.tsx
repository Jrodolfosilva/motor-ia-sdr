// Marca do painel (menu lateral, topo do celular e login): robô animado, parado para quem pede menos movimento no aparelho.
import animated from './assets/logo.webp';
import still from './assets/logo.png';

export function Logo() {
  return (
    <>
      <picture className="logo-mark">
        <source srcSet={still} media="(prefers-reduced-motion: reduce)" />
        {/* a imagem parada fica por baixo só até a animada carregar */}
        <img src={animated} alt="" width={100} height={100} style={{ backgroundImage: `url(${still})` }} onLoad={(e) => { e.currentTarget.style.backgroundImage = 'none'; }} />
      </picture>
      <span className="logo-text">HUB IA<small>WHATSAPP</small></span>
    </>
  );
}
