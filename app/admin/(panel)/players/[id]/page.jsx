import PlayerDetail from '@/components/admin/PlayerDetail';

export const metadata = { title: 'Player · Admin' };
export default async function Page({ params }) {
  const { id } = await params;
  return <PlayerDetail id={id} />;
}
