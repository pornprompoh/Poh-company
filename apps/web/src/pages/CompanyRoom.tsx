import type { Company } from '@poh-company/shared';
import { ArrowLeft, Building2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { getSupabaseClient } from '@/core/supabase-client';

type CompanyHeaderInfo = Pick<Company, 'slug' | 'name' | 'domain_type'>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function CompanyRoom() {
  const { slug = '' } = useParams();
  const [company, setCompany] = useState<CompanyHeaderInfo | null>(null);

  useEffect(() => {
    if (slug.length === 0) {
      return;
    }

    const supabase = getSupabaseClient();
    let active = true;

    void supabase
      .from('companies')
      .select('slug, name, domain_type')
      .eq('slug', slug)
      .maybeSingle()
      .then(({ data }) => {
        if (!active || !isRecord(data)) {
          return;
        }
        if (
          typeof data.slug === 'string' &&
          typeof data.name === 'string' &&
          typeof data.domain_type === 'string'
        ) {
          setCompany({
            slug: data.slug,
            name: data.name,
            domain_type: data.domain_type,
          });
        }
      });

    return () => {
      active = false;
    };
  }, [slug]);

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-6 py-8">
      <div>
        <Link to="/">
          <Button variant="ghost" size="sm" className="-ml-2">
            <ArrowLeft className="h-4 w-4" />
            <span>Dashboard</span>
          </Button>
        </Link>
      </div>

      <Card>
        <CardHeader className="space-y-2">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Building2 className="h-4 w-4 text-muted-foreground" />
              <CardTitle className="text-base">{company?.name ?? slug}</CardTitle>
            </div>
            <Badge variant="outline" className="font-mono text-[11px]">
              {company?.domain_type ?? 'workspace'}
            </Badge>
          </div>
          <CardDescription className="font-mono">/company/{slug}</CardDescription>
        </CardHeader>
        <CardContent>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Room shell ready for Phase 4 — PixiJS Isometric Office, Live Chat Feed, and React Flow
            Workflow Editor will mount here.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
