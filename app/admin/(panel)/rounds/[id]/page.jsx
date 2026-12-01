import RoundDetail from '@/components/admin/RoundDetail';

export const metadata = { title: 'Round · Admin' };
export default async function Page({ params }) {
  const { id } = await params;
  return <RoundDetail id={id} />;
}
